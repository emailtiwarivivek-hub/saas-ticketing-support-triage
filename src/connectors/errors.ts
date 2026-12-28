/** The service did not answer properly. Trying again later can help. */
export class ServiceUnavailableError extends Error { override name = "ServiceUnavailableError"; }
/** The service refused the request itself. Trying again cannot help. */
export class ServiceRejectedError extends Error { override name = "ServiceRejectedError"; }
/** Our access was withdrawn. An admin must connect again. */
export class ConnectionLostError extends Error { override name = "ConnectionLostError"; }
export class ConnectedElsewhereError extends Error { override name = "ConnectedElsewhereError"; }
/** The ticket is closed in the other system, so nothing can be added. */
export class TicketClosedError extends ServiceRejectedError { override name = "TicketClosedError"; }
/** Only an administrator of the other system can connect it. */
export class NotAdminError extends Error { override name = "NotAdminError"; }
