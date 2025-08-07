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

export interface UnifiedOAuthProviderOptions extends OAuthProviderOptions {
  autoAuthenticate?: boolean
  transportStrategy?: 'sse-only' | 'http-only' | 'sse-first' | 'http-first'
}

/**
 * Unified OAuth client provider that combines NodeOAuthClientProvider and EnhancedNodeOAuthClientProvider.
 * This is a single implementation that includes all features from both providers.
 */
export class UnifiedOAuthClientProvider implements OAuthClientProvider {
  private serverUrlHash: string
  private callbackPath: string
  private clientName: string
  private clientUri: string
  private softwareId: string
  private softwareVersion: string
  private staticOAuthClientMetadata: StaticOAuthClientMetadata
  private staticOAuthClientInfo: StaticOAuthClientInformationFull
  private authorizeResource: string | undefined
  private _state: string
  
  // Enhanced features
  private authCoordinator?: AuthCoordinator
  private authInitialized = false
  private authenticationPromise?: Promise<void>
  private events: EventEmitter
  private authServer?: Server
  private unifiedOptions: UnifiedOAuthProviderOptions

  constructor(readonly options: UnifiedOAuthProviderOptions) {
    // Initialize base properties
    this.serverUrlHash = getServerUrlHash(options.serverUrl)
    this.callbackPath = options.callbackPath || '/oauth/callback'
    this.clientName = options.clientName || 'MCP CLI Client'
    this.clientUri = options.clientUri || 'https://github.com/modelcontextprotocol/mcp-cli'
    this.softwareId = options.softwareId || '2e6dc280-f3c3-4e01-99a7-8181dbd1d23d'
    this.softwareVersion = options.softwareVersion || MCP_REMOTE_VERSION
    this.staticOAuthClientMetadata = options.staticOAuthClientMetadata
    this.staticOAuthClientInfo = options.staticOAuthClientInfo
    this.authorizeResource = options.authorizeResource
    this._state = randomUUID()
    
    // Initialize enhanced features
    this.unifiedOptions = options
    this.events = new EventEmitter()
  }

  get redirectUrl(): string {
    return `http://${this.options.host}:${this.options.callbackPort}${this.callbackPath}`
  }

  get clientMetadata() {
    return {
      redirect_uris: [this.redirectUrl],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: this.clientName,
      client_uri: this.clientUri,
      software_id: this.softwareId,
      software_version: this.softwareVersion,
      ...this.staticOAuthClientMetadata,
    }
  }

  state(): string {
    return this._state
  }

  async clientInformation(): Promise<OAuthClientInformationFull | undefined> {
    if (DEBUG) debugLog('Reading client info')
    if (this.staticOAuthClientInfo) {
      if (DEBUG) debugLog('Returning static client info')
      return this.staticOAuthClientInfo
    }
    const clientInfo = await readJsonFile<OAuthClientInformationFull>(
      this.serverUrlHash,
      'client_info.json',
      OAuthClientInformationFullSchema,
    )
    if (DEBUG) debugLog('Client info result:', clientInfo ? 'Found' : 'Not found')
    return clientInfo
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
    if (this.authenticationPromise) {
      if (DEBUG) debugLog('UnifiedProvider: Already authenticating, returning null')
      return null
    }

    // Try to read tokens from storage
    const tokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)

    if (DEBUG) {
      if (tokens) {
        const timeLeft = tokens.expires_in || 0
        if (typeof tokens.expires_in !== 'number' || tokens.expires_in < 0) {
          debugLog('⚠️ WARNING: Invalid expires_in detected while reading tokens ⚠️', {
            expiresIn: tokens.expires_in,
            tokenObject: JSON.stringify(tokens),
            stack: new Error('Invalid expires_in value').stack,
          })
        }
        debugLog('Token result:', {
          found: true,
          hasAccessToken: !!tokens.access_token,
          hasRefreshToken: !!tokens.refresh_token,
          expiresIn: `${timeLeft} seconds`,
          isExpired: timeLeft <= 0,
          expiresInValue: tokens.expires_in,
        })
      } else {
        debugLog('Token result: Not found')
      }
    }

    // If no tokens and auto-authenticate is enabled, trigger authentication
    if (!tokens && this.unifiedOptions.autoAuthenticate !== false && !this.authInitialized) {
      log('No tokens found, triggering automatic authentication...')
      await this.ensureAuthenticated()
      // Return tokens after authentication
      const newTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
      if (DEBUG) debugLog('UnifiedProvider: tokens after auth:', newTokens ? 'Found' : 'Not found')
      return newTokens
    }

    return tokens
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    if (DEBUG) {
      const timeLeft = tokens.expires_in || 0
      if (typeof tokens.expires_in !== 'number' || tokens.expires_in < 0) {
        debugLog('⚠️ WARNING: Invalid expires_in detected in tokens ⚠️', {
          expiresIn: tokens.expires_in,
          tokenObject: JSON.stringify(tokens),
          stack: new Error('Invalid expires_in value').stack,
        })
      }
      debugLog('Saving tokens', {
        hasAccessToken: !!tokens.access_token,
        hasRefreshToken: !!tokens.refresh_token,
        expiresIn: `${timeLeft} seconds`,
        expiresInValue: tokens.expires_in,
      })
    }
    await writeJsonFile(this.serverUrlHash, 'tokens.json', tokens)
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    if (this.authorizeResource) {
      authorizationUrl.searchParams.set('resource', this.authorizeResource)
    }

    log(`\nPlease authorize this client by visiting:\n${authorizationUrl.toString()}\n`)

    if (DEBUG) debugLog('Redirecting to authorization URL', authorizationUrl.toString())

    try {
      await open(sanitizeUrl(authorizationUrl.toString()))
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

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier'): Promise<void> {
    if (DEBUG) debugLog(`Invalidating credentials: ${scope}`)

    switch (scope) {
      case 'all':
        await Promise.all([
          deleteConfigFile(this.serverUrlHash, 'client_info.json'),
          deleteConfigFile(this.serverUrlHash, 'tokens.json'),
          deleteConfigFile(this.serverUrlHash, 'code_verifier.txt'),
        ])
        if (DEBUG) debugLog('All credentials invalidated')
        break

      case 'client':
        await deleteConfigFile(this.serverUrlHash, 'client_info.json')
        if (DEBUG) debugLog('Client information invalidated')
        break

      case 'tokens':
        await deleteConfigFile(this.serverUrlHash, 'tokens.json')
        if (DEBUG) debugLog('OAuth tokens invalidated')
        break

      case 'verifier':
        await deleteConfigFile(this.serverUrlHash, 'code_verifier.txt')
        if (DEBUG) debugLog('Code verifier invalidated')
        break

      default:
        throw new Error(`Unknown credential scope: ${scope}`)
    }
  }

  /**
   * Enhanced authentication method
   */
  async ensureAuthenticated(): Promise<void> {
    log('UnifiedProvider: ensureAuthenticated called')
    
    // Check if tokens already exist
    const existingTokens = await readJsonFile<OAuthTokens>(this.serverUrlHash, 'tokens.json', OAuthTokensSchema)
    if (existingTokens?.access_token) {
      log('Tokens already exist, skipping authentication')
      if (DEBUG) debugLog('Existing tokens:', existingTokens)
      return
    }
    
    log('No existing tokens found, need to authenticate')

    // If authentication is already in progress, wait for it
    if (this.authenticationPromise) {
      if (DEBUG) debugLog('Authentication already in progress, waiting...')
      return this.authenticationPromise
    }

    // Start authentication process
    this.authenticationPromise = this._performAuthentication()
    
    try {
      await this.authenticationPromise
    } finally {
      this.authenticationPromise = undefined
    }
  }

  /**
   * Performs the actual authentication flow
   */
  private async _performAuthentication(): Promise<void> {
    log('Starting automatic authentication flow...')
    log(`Server URL: ${this.options.serverUrl}`)
    log(`Server URL Hash: ${this.serverUrlHash}`)
    log(`Callback Port: ${this.options.callbackPort}`)
    
    // Create auth coordinator if not exists
    if (!this.authCoordinator) {
      log('Creating auth coordinator...')
      this.authCoordinator = createLazyAuthCoordinator(
        this.serverUrlHash,
        this.options.callbackPort,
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
      this.authInitialized = true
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
      log(`Using transport strategy: ${this.unifiedOptions.transportStrategy || 'http-first'}`)
      
      transport = await connectToRemoteServer(
        null,
        this.options.serverUrl,
        this,
        {},
        authInitializer,
        this.unifiedOptions.transportStrategy || 'http-first',
        new Set(),
        { skipReconnectAfterAuth: true }
      )
      
      log('Authentication completed successfully')
      this.authInitialized = true
      
      // Wait for tokens to be saved
      await new Promise(resolve => setTimeout(resolve, 500))
      
    } catch (error: any) {
      log(`Authentication failed: ${error}`)
      console.error('Full authentication error:', error)
      throw error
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
   * Static factory method to create a unified provider with automatic authentication
   */
  static createWithAutoAuth(options: Omit<UnifiedOAuthProviderOptions, 'autoAuthenticate'>): UnifiedOAuthClientProvider {
    return new UnifiedOAuthClientProvider({
      ...options,
      autoAuthenticate: true
    })
  }
}