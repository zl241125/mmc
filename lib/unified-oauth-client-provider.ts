import { EventEmitter } from 'events'
import { Server } from 'http'
import open from 'open'
import { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import {
  OAuthClientInformationFull,
  OAuthClientInformationFullSchema,
  OAuthTokens,
  OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { OAuthProviderOptions, StaticOAuthClientMetadata, StaticOAuthClientInformationFull } from './types'
import { readJsonFile, writeJsonFile, readTextFile, writeTextFile, deleteConfigFile } from './mcp-auth-config'
import { getServerUrlHash, log, debugLog, DEBUG, MCP_REMOTE_VERSION } from './utils'
import { sanitizeUrl } from 'strict-url-sanitise'
import { randomUUID } from 'node:crypto'
import { createLazyAuthCoordinator, AuthCoordinator } from './coordination'
import { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  OAuthError,
  OAuthTokenError,
  OAuthAuthenticationError,
  OAuthConfigError,
  validateTokens,
  validateClientInformation,
  isTokenExpired,
  TransportStrategy,
  CredentialScope,
  isValidCredentialScope,
  ValidatedUnifiedOAuthOptions,
  validateOptions,
  AuthenticationState
} from './oauth-types'

export interface UnifiedOAuthProviderOptions extends OAuthProviderOptions {
  autoAuthenticate?: boolean
  transportStrategy?: TransportStrategy
}

/**
 * Unified OAuth client provider that combines NodeOAuthClientProvider and EnhancedNodeOAuthClientProvider.
 * This is a single implementation that includes all features from both providers.
 */
export class UnifiedOAuthClientProvider implements OAuthClientProvider {
  private readonly serverUrlHash: string
  private readonly validatedOptions: ValidatedUnifiedOAuthOptions
  private readonly _state: string
  private readonly events: EventEmitter
  
  // Enhanced features
  private authCoordinator?: AuthCoordinator
  private authServer?: Server
  private authenticationPromise?: Promise<void>
  private authState: AuthenticationState = {
    isAuthenticating: false,
    isAuthenticated: false
  }

  constructor(readonly options: UnifiedOAuthProviderOptions) {
    // Validate options
    try {
      this.validatedOptions = validateOptions(options as unknown as Record<string, unknown>)
    } catch (error) {
      throw new OAuthConfigError(`Invalid provider options: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
    
    // Initialize base properties
    this.serverUrlHash = getServerUrlHash(this.validatedOptions.serverUrl)
    this._state = randomUUID()
    
    // Initialize enhanced features
    this.events = new EventEmitter()
  }

  get redirectUrl(): string {
    return `http://${this.validatedOptions.host}:${this.validatedOptions.callbackPort}${this.validatedOptions.callbackPath}`
  }

  get clientMetadata() {
    return {
      redirect_uris: [this.redirectUrl],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: this.validatedOptions.clientName,
      client_uri: this.validatedOptions.clientUri,
      software_id: this.validatedOptions.softwareId,
      software_version: this.validatedOptions.softwareVersion,
      ...this.validatedOptions.staticOAuthClientMetadata,
    }
  }

  state(): string {
    return this._state
  }

  async clientInformation(): Promise<OAuthClientInformationFull | undefined> {
    if (DEBUG) debugLog('Reading client info')
    if (this.validatedOptions.staticOAuthClientInfo) {
      if (DEBUG) debugLog('Returning static client info')
      return this.validatedOptions.staticOAuthClientInfo
    }
    
    try {
      const clientInfo = await readJsonFile<OAuthClientInformationFull>(
        this.serverUrlHash,
        'client_info.json',
        OAuthClientInformationFullSchema,
      )
      
      if (clientInfo) {
        // Validate the loaded client information
        return validateClientInformation(clientInfo)
      }
      
      if (DEBUG) debugLog('Client info result: Not found')
      return undefined
    } catch (error) {
      if (error instanceof OAuthConfigError) {
        throw error
      }
      if (DEBUG) debugLog('Error reading client info:', error)
      return undefined
    }
  }

  async saveClientInformation(clientInformation: OAuthClientInformationFull): Promise<void> {
    if (DEBUG) debugLog('Saving client info', { client_id: clientInformation.client_id })
    await writeJsonFile(this.serverUrlHash, 'client_info.json', clientInformation)
  }

  /**
   * Enhanced tokens() method that can trigger automatic authentication
   */
  async tokens(): Promise<OAuthTokens | undefined> {
    if (DEBUG) {
      debugLog('UnifiedProvider: tokens() called')
      debugLog('Token request stack trace:', new Error().stack)
    }

    // If we're already in the authentication process, just return null
    if (this.authState.isAuthenticating) {
      if (DEBUG) debugLog('UnifiedProvider: Already authenticating, returning null')
      return undefined
    }

    try {
      // Try to read tokens from storage
      const tokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)

      if (tokens) {
        // Validate tokens
        const validatedTokens = validateTokens(tokens)
        
        // Check if tokens are expired
        if (isTokenExpired(validatedTokens, 300)) { // 5 minute buffer
          if (DEBUG) debugLog('Tokens are expired or expiring soon')
          
          // If auto-authenticate is enabled, trigger re-authentication
          if (this.validatedOptions.autoAuthenticate && !this.authState.isAuthenticated) {
            log('Tokens expired, triggering re-authentication...')
            await this.ensureAuthenticated()
            
            // Return new tokens after authentication
            const newTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
            return newTokens ? validateTokens(newTokens) : undefined
          }
        }
        
        if (DEBUG) {
          debugLog('Token result:', {
            found: true,
            hasAccessToken: !!validatedTokens.access_token,
            hasRefreshToken: !!validatedTokens.refresh_token,
            expiresIn: validatedTokens.expires_in ? `${validatedTokens.expires_in} seconds` : 'unknown',
            isExpired: isTokenExpired(validatedTokens)
          })
        }
        
        return validatedTokens
      }

      if (DEBUG) debugLog('Token result: Not found')

      // If no tokens and auto-authenticate is enabled, trigger authentication
      if (this.validatedOptions.autoAuthenticate && !this.authState.isAuthenticated) {
        log('No tokens found, triggering automatic authentication...')
        await this.ensureAuthenticated()
        
        // Return tokens after authentication
        const newTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
        return newTokens ? validateTokens(newTokens) : undefined
      }

      return undefined
    } catch (error) {
      if (error instanceof OAuthTokenError) {
        log(`Invalid tokens detected: ${error.message}`)
        // Optionally trigger re-authentication
        if (this.validatedOptions.autoAuthenticate) {
          await this.ensureAuthenticated()
          const newTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
          return newTokens ? validateTokens(newTokens) : undefined
        }
      }
      throw error
    }
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    // Validate tokens before saving
    const validatedTokens = validateTokens(tokens)
    
    if (DEBUG) {
      debugLog('Saving tokens', {
        hasAccessToken: !!validatedTokens.access_token,
        hasRefreshToken: !!validatedTokens.refresh_token,
        expiresIn: validatedTokens.expires_in ? `${validatedTokens.expires_in} seconds` : 'unknown',
        isExpired: isTokenExpired(validatedTokens)
      })
    }
    
    await writeJsonFile(this.serverUrlHash, 'tokens.json', validatedTokens)
    
    // Update authentication state
    this.authState.isAuthenticated = true
    this.authState.lastAuthTime = new Date()
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    if (!authorizationUrl || !(authorizationUrl instanceof URL)) {
      throw new OAuthAuthenticationError('Invalid authorization URL')
    }
    
    if (this.validatedOptions.authorizeResource) {
      authorizationUrl.searchParams.set('resource', this.validatedOptions.authorizeResource)
    }

    const urlString = authorizationUrl.toString()
    log(`\nPlease authorize this client by visiting:\n${urlString}\n`)

    if (DEBUG) debugLog('Redirecting to authorization URL', urlString)

    try {
      await open(sanitizeUrl(urlString))
      log('Browser opened automatically.')
    } catch (error) {
      log('Could not open browser automatically. Please copy and paste the URL above into your browser.')
      if (DEBUG) debugLog('Failed to open browser', error)
    }
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    if (DEBUG) debugLog('Saving code verifier')
    await writeTextFile(this.serverUrlHash, 'code_verifier.txt', codeVerifier)
  }

  async codeVerifier(): Promise<string> {
    if (DEBUG) debugLog('Reading code verifier')
    const verifier = await readTextFile(this.serverUrlHash, 'code_verifier.txt', 'No code verifier saved for session')
    if (DEBUG) debugLog('Code verifier found:', !!verifier)
    return verifier
  }

  async invalidateCredentials(scope: CredentialScope): Promise<void> {
    if (!isValidCredentialScope(scope)) {
      throw new OAuthConfigError(`Invalid credential scope: ${scope}`)
    }
    
    if (DEBUG) debugLog(`Invalidating credentials: ${scope}`)

    try {
      switch (scope) {
        case 'all':
          await Promise.all([
            deleteConfigFile(this.serverUrlHash, 'client_info.json'),
            deleteConfigFile(this.serverUrlHash, 'tokens.json'),
            deleteConfigFile(this.serverUrlHash, 'code_verifier.txt'),
          ])
          this.authState.isAuthenticated = false
          if (DEBUG) debugLog('All credentials invalidated')
          break

        case 'client':
          await deleteConfigFile(this.serverUrlHash, 'client_info.json')
          if (DEBUG) debugLog('Client information invalidated')
          break

        case 'tokens':
          await deleteConfigFile(this.serverUrlHash, 'tokens.json')
          this.authState.isAuthenticated = false
          if (DEBUG) debugLog('OAuth tokens invalidated')
          break

        case 'verifier':
          await deleteConfigFile(this.serverUrlHash, 'code_verifier.txt')
          if (DEBUG) debugLog('Code verifier invalidated')
          break
      }
    } catch (error) {
      throw new OAuthError(`Failed to invalidate credentials: ${error instanceof Error ? error.message : 'Unknown error'}`, 'INVALIDATE_ERROR', error)
    }
  }

  /**
   * Enhanced authentication method
   */
  async ensureAuthenticated(): Promise<void> {
    log('UnifiedProvider: ensureAuthenticated called')
    
    // Check if already authenticated
    if (this.authState.isAuthenticated) {
      // Verify tokens still exist and are valid
      try {
        const tokens = await this.tokens()
        if (tokens && !isTokenExpired(tokens)) {
          if (DEBUG) debugLog('Already authenticated with valid tokens')
          return
        }
      } catch (error) {
        if (DEBUG) debugLog('Error checking existing tokens:', error)
      }
    }
    
    log('Need to authenticate')

    // If authentication is already in progress, wait for it
    if (this.authenticationPromise) {
      if (DEBUG) debugLog('Authentication already in progress, waiting...')
      return this.authenticationPromise
    }

    // Update state
    this.authState.isAuthenticating = true
    this.authState.authError = undefined

    // Start authentication process
    this.authenticationPromise = this._performAuthentication()
    
    try {
      await this.authenticationPromise
      this.authState.isAuthenticated = true
      this.authState.lastAuthTime = new Date()
    } catch (error) {
      this.authState.authError = error instanceof Error ? error : new Error('Unknown authentication error')
      throw error
    } finally {
      this.authState.isAuthenticating = false
      this.authenticationPromise = undefined
    }
  }

  /**
   * Performs the actual authentication flow
   */
  private async _performAuthentication(): Promise<void> {
    log('Starting automatic authentication flow...')
    log(`Server URL: ${this.validatedOptions.serverUrl}`)
    log(`Server URL Hash: ${this.serverUrlHash}`)
    log(`Callback Port: ${this.validatedOptions.callbackPort}`)
    
    try {
      // Create auth coordinator if not exists
      if (!this.authCoordinator) {
        log('Creating auth coordinator...')
        this.authCoordinator = createLazyAuthCoordinator(
          this.serverUrlHash,
          this.validatedOptions.callbackPort,
          this.events
        )
      }

      // Initialize authentication
      log('Calling authCoordinator.initializeAuth()...')
      const authState = await this.authCoordinator.initializeAuth()
      log('Auth state received:', { skipBrowserAuth: authState.skipBrowserAuth, hasServer: !!authState.server })
      this.authServer = authState.server

      // If auth was completed by another instance, just use the tokens from disk
      if (authState.skipBrowserAuth) {
        log('Authentication was completed by another instance - using tokens from disk')
        // Wait a bit to ensure tokens are saved to disk
        await new Promise((resolve) => setTimeout(resolve, 1000))
        
        // Verify tokens exist
        const tokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
        if (!tokens) {
          throw new OAuthAuthenticationError('Expected tokens from another instance but none found')
        }
        
        validateTokens(tokens)
        return
      }

      // Create auth initializer for connectToRemoteServer
      const authInitializer = async () => ({
        waitForAuthCode: authState.waitForAuthCode,
        skipBrowserAuth: authState.skipBrowserAuth,
      })

      // Import connectToRemoteServer for auth flow
      const { connectToRemoteServer } = await import('./utils.js')
      
      // Connect to remote server to trigger authentication
      let transport: Transport | null = null
      try {
        log('Connecting to server to trigger authentication...')
        log(`Using transport strategy: ${this.validatedOptions.transportStrategy}`)
        
        transport = await connectToRemoteServer(
          null,
          this.validatedOptions.serverUrl,
          this,
          {},
          authInitializer,
          this.validatedOptions.transportStrategy,
          new Set(),
          { skipReconnectAfterAuth: true }
        )
        
        log('Authentication completed successfully')
        
        // Wait for tokens to be saved
        await new Promise(resolve => setTimeout(resolve, 500))
        
        // Verify tokens were saved
        const savedTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
        if (!savedTokens) {
          throw new OAuthAuthenticationError('Authentication completed but no tokens were saved')
        }
        
        validateTokens(savedTokens)
        
      } finally {
        // Close the transport if it was opened
        if (transport) {
          try {
            await transport.close()
          } catch (closeError) {
            if (DEBUG) debugLog('Error closing transport after auth', closeError)
          }
        }
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error'
      log(`Authentication failed: ${errorMessage}`)
      
      if (error instanceof OAuthError) {
        throw error
      }
      
      throw new OAuthAuthenticationError(`Authentication flow failed: ${errorMessage}`, error)
    }
  }

  /**
   * Clean up resources
   */
  async cleanup(): Promise<void> {
    if (this.authServer) {
      try {
        await new Promise<void>((resolve, reject) => {
          this.authServer!.close((err) => {
            if (err) reject(err)
            else resolve()
          })
        })
        if (DEBUG) debugLog('Auth server closed')
      } catch (error) {
        if (DEBUG) debugLog('Error closing auth server', error)
      }
    }
    
    // Clean up event listeners
    this.events.removeAllListeners()
  }

  /**
   * Get current authentication state
   */
  getAuthenticationState(): Readonly<AuthenticationState> {
    return { ...this.authState }
  }

  /**
   * Static factory method to create a unified provider with automatic authentication
   */
  static createWithAutoAuth(options: Omit<UnifiedOAuthProviderOptions, 'autoAuthenticate'>): UnifiedOAuthClientProvider {
    return new UnifiedOAuthClientProvider({
      ...options,
      autoAuthenticate: true
    })
  }
}