import { OAuthTokens, OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'

/**
 * Custom error types for OAuth operations
 */
export class OAuthError extends Error {
  constructor(message: string, public readonly code: string, public readonly details?: unknown) {
    super(message)
    this.name = 'OAuthError'
  }
}

export class OAuthTokenError extends OAuthError {
  constructor(message: string, details?: unknown) {
    super(message, 'TOKEN_ERROR', details)
    this.name = 'OAuthTokenError'
  }
}

export class OAuthAuthenticationError extends OAuthError {
  constructor(message: string, details?: unknown) {
    super(message, 'AUTH_ERROR', details)
    this.name = 'OAuthAuthenticationError'
  }
}

export class OAuthConfigError extends OAuthError {
  constructor(message: string, details?: unknown) {
    super(message, 'CONFIG_ERROR', details)
    this.name = 'OAuthConfigError'
  }
}

/**
 * Type guards for OAuth types
 */
export function isValidOAuthTokens(tokens: unknown): tokens is OAuthTokens {
  if (!tokens || typeof tokens !== 'object') {
    return false
  }
  
  const t = tokens as Record<string, unknown>
  
  // Required fields
  if (typeof t.access_token !== 'string' || !t.access_token) {
    return false
  }
  
  // Optional fields with type checking
  if (t.refresh_token !== undefined && typeof t.refresh_token !== 'string') {
    return false
  }
  
  if (t.expires_in !== undefined && (typeof t.expires_in !== 'number' || t.expires_in < 0)) {
    return false
  }
  
  if (t.token_type !== undefined && typeof t.token_type !== 'string') {
    return false
  }
  
  if (t.scope !== undefined && typeof t.scope !== 'string') {
    return false
  }
  
  return true
}

export function isValidClientInformation(info: unknown): info is OAuthClientInformationFull {
  if (!info || typeof info !== 'object') {
    return false
  }
  
  const i = info as Record<string, unknown>
  
  // Required fields
  if (typeof i.client_id !== 'string' || !i.client_id) {
    return false
  }
  
  if (typeof i.client_secret !== 'string') {
    return false
  }
  
  // Optional fields
  if (i.redirect_uris !== undefined && !Array.isArray(i.redirect_uris)) {
    return false
  }
  
  if (i.token_endpoint_auth_method !== undefined && typeof i.token_endpoint_auth_method !== 'string') {
    return false
  }
  
  return true
}

/**
 * Validation helpers
 */
export function validateTokens(tokens: unknown): OAuthTokens {
  if (!isValidOAuthTokens(tokens)) {
    throw new OAuthTokenError('Invalid OAuth tokens format', { tokens })
  }
  return tokens
}

export function validateClientInformation(info: unknown): OAuthClientInformationFull {
  if (!isValidClientInformation(info)) {
    throw new OAuthConfigError('Invalid client information format', { info })
  }
  return info
}

/**
 * Token expiry helpers
 */
export function isTokenExpired(tokens: OAuthTokens, bufferSeconds: number = 0): boolean {
  if (!tokens.expires_in) {
    // If no expiry info, assume not expired
    return false
  }
  
  return tokens.expires_in <= bufferSeconds
}

export function getTokenExpiryTime(tokens: OAuthTokens): Date | null {
  if (!tokens.expires_in || typeof tokens.expires_in !== 'number') {
    return null
  }
  
  const expiryMs = tokens.expires_in * 1000
  return new Date(Date.now() + expiryMs)
}

/**
 * Strict type for credential scopes
 */
export const CREDENTIAL_SCOPES = ['all', 'client', 'tokens', 'verifier'] as const
export type CredentialScope = typeof CREDENTIAL_SCOPES[number]

export function isValidCredentialScope(scope: string): scope is CredentialScope {
  return CREDENTIAL_SCOPES.includes(scope as CredentialScope)
}

/**
 * Transport strategies
 */
export const TRANSPORT_STRATEGIES = ['sse-only', 'http-only', 'sse-first', 'http-first'] as const
export type TransportStrategy = typeof TRANSPORT_STRATEGIES[number]

export function isValidTransportStrategy(strategy: string): strategy is TransportStrategy {
  return TRANSPORT_STRATEGIES.includes(strategy as TransportStrategy)
}

/**
 * Authentication state type
 */
export interface AuthenticationState {
  isAuthenticating: boolean
  isAuthenticated: boolean
  lastAuthTime?: Date
  authError?: Error
}

/**
 * Validated options type
 */
export interface ValidatedUnifiedOAuthOptions {
  serverUrl: string
  callbackPort: number
  host: string
  callbackPath: string
  configDir?: string
  clientName: string
  clientUri: string
  softwareId: string
  softwareVersion: string
  staticOAuthClientMetadata?: Record<string, unknown>
  staticOAuthClientInfo?: OAuthClientInformationFull
  authorizeResource?: string
  autoAuthenticate: boolean
  transportStrategy: TransportStrategy
}

export function validateOptions(options: Record<string, unknown>): ValidatedUnifiedOAuthOptions {
  if (!options.serverUrl || typeof options.serverUrl !== 'string') {
    throw new OAuthConfigError('serverUrl is required and must be a string')
  }
  
  if (!options.callbackPort || typeof options.callbackPort !== 'number' || options.callbackPort <= 0) {
    throw new OAuthConfigError('callbackPort is required and must be a positive number')
  }
  
  if (!options.host || typeof options.host !== 'string') {
    throw new OAuthConfigError('host is required and must be a string')
  }
  
  const transportStrategy = options.transportStrategy || 'http-first'
  if (!isValidTransportStrategy(transportStrategy as string)) {
    throw new OAuthConfigError(`Invalid transport strategy: ${transportStrategy}`)
  }
  
  return {
    serverUrl: options.serverUrl,
    callbackPort: options.callbackPort,
    host: options.host,
    callbackPath: (options.callbackPath as string) || '/oauth/callback',
    configDir: options.configDir as string | undefined,
    clientName: (options.clientName as string) || 'MCP CLI Client',
    clientUri: (options.clientUri as string) || 'https://github.com/modelcontextprotocol/mcp-cli',
    softwareId: (options.softwareId as string) || '2e6dc280-f3c3-4e01-99a7-8181dbd1d23d',
    softwareVersion: (options.softwareVersion as string) || '1.0.0',
    staticOAuthClientMetadata: options.staticOAuthClientMetadata as Record<string, unknown> | undefined,
    staticOAuthClientInfo: options.staticOAuthClientInfo as OAuthClientInformationFull | undefined,
    authorizeResource: options.authorizeResource as string | undefined,
    autoAuthenticate: options.autoAuthenticate !== false,
    transportStrategy: transportStrategy as TransportStrategy,
  }
}