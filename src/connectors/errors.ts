/** The service did not answer properly. Trying again later can help. */
export class ServiceUnavailableError extends Error { override name = "ServiceUnavailableError"; }
/** The service refused the request itself. Trying again cannot help. */
export class ServiceRejectedError extends Error { override name = "ServiceRejectedError"; }
/** Our access was withdrawn. An admin must connect again. */
export class ConnectionLostError extends Error { override name = "ConnectionLostError"; }
export class ConnectedElsewhereError extends Error { override name = "ConnectedElsewhereError"; }
