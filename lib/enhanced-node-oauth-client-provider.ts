import { EventEmitter } from 'events'
import { Server } from 'http'
import { NodeOAuthClientProvider } from './node-oauth-client-provider'
import { OAuthProviderOptions } from './types'
import { createLazyAuthCoordinator, AuthCoordinator } from './coordination'
import { log, debugLog, DEBUG, getServerUrlHash } from './utils'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'

export interface EnhancedOAuthProviderOptions extends OAuthProviderOptions {
  // Whether to automatically handle authentication when needed
  autoAuthenticate?: boolean
  // Transport strategy to use for initial auth connection
  transportStrategy?: 'sse-only' | 'http-only' | 'sse-first' | 'http-first'
}

/**
 * Enhanced OAuth client provider that automatically handles authentication flow
 * when MultiServerMCPClient encounters authentication errors.
 */
export class EnhancedNodeOAuthClientProvider extends NodeOAuthClientProvider {
  private authCoordinator?: AuthCoordinator
  private authInitialized = false
  private authenticationPromise?: Promise<void>
  private events: EventEmitter
  private authServer?: Server
  private enhancedOptions: EnhancedOAuthProviderOptions
  private _serverUrlHash: string

  constructor(options: EnhancedOAuthProviderOptions) {
    super(options)
    this.enhancedOptions = options
    this.events = new EventEmitter()
    // Calculate serverUrlHash since parent's is private
    this._serverUrlHash = getServerUrlHash(options.serverUrl)
  }

  /**
   * Ensures that authentication has been completed before proceeding.
   * This method will be called automatically when tokens() is called and no tokens exist.
   * 
   * @returns Promise that resolves when authentication is complete
   */
  async ensureAuthenticated(): Promise<void> {
    log('EnhancedProvider: ensureAuthenticated called')
    
    // If already authenticated, check if tokens are still valid
    const existingTokens = await super.tokens()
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
    log(`Server URL Hash: ${this._serverUrlHash}`)
    log(`Callback Port: ${this.options.callbackPort}`)
    
    // Create auth coordinator if not exists
    if (!this.authCoordinator) {
      log('Creating auth coordinator...')
      this.authCoordinator = createLazyAuthCoordinator(
        this._serverUrlHash,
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
    // We use skipReconnectAfterAuth to prevent unnecessary reconnection
    let transport: Transport | null = null
    try {
      log('Connecting to server to trigger authentication...')
      log(`Using transport strategy: ${this.enhancedOptions.transportStrategy || 'http-first'}`)
      
      transport = await connectToRemoteServer(
        null,
        this.options.serverUrl,
        this,
        {},
        authInitializer,
        this.enhancedOptions.transportStrategy || 'http-first',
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
   * Override tokens() to automatically trigger authentication if needed
   */
  async tokens() {
    if (DEBUG) debugLog('EnhancedProvider: tokens() called')
    
    // If we're already in the authentication process, just return null
    // This prevents recursive calls when connectToRemoteServer checks for tokens
    if (this.authenticationPromise) {
      if (DEBUG) debugLog('EnhancedProvider: Already authenticating, returning null')
      return null
    }
    
    const tokens = await super.tokens()
    
    if (DEBUG) debugLog('EnhancedProvider: existing tokens:', tokens ? 'Found' : 'Not found')
    
    // If no tokens and auto-authenticate is enabled (default), trigger authentication
    if (!tokens && this.enhancedOptions.autoAuthenticate !== false && !this.authInitialized) {
      log('No tokens found, triggering automatic authentication...')
      await this.ensureAuthenticated()
      // Return tokens after authentication
      const newTokens = await super.tokens()
      if (DEBUG) debugLog('EnhancedProvider: tokens after auth:', newTokens ? 'Found' : 'Not found')
      return newTokens
    }
    
    return tokens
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
   * Static factory method to create an enhanced provider with automatic authentication
   */
  static createWithAutoAuth(options: Omit<EnhancedOAuthProviderOptions, 'autoAuthenticate'>): EnhancedNodeOAuthClientProvider {
    return new EnhancedNodeOAuthClientProvider({
      ...options,
      autoAuthenticate: true
    })
  }
}