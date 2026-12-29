/** The service did not answer properly. Trying again later can help. */
export class ServiceUnavailableError extends Error { override name = "ServiceUnavailableError"; }
/** The service refused the request itself. Trying again cannot help. */
export class ServiceRejectedError extends Error {
  override name = "ServiceRejectedError";
  /** `detail` is shown to teammates, so it must not quote the service. */
  constructor(message?: string, readonly detail?: string) { super(message); }
}
/** Our access was withdrawn. An admin must connect again. */
export class ConnectionLostError extends Error { override name = "ConnectionLostError"; }
export class ConnectedElsewhereError extends Error { override name = "ConnectedElsewhereError"; }
/** Shopify has not approved our app for customer details. */
export class ProtectedDataError extends ServiceRejectedError {
  override name = "ProtectedDataError";
  constructor() { super("not approved", "Shopify has not approved this app for customer details yet."); }
}
/** The ticket is closed in the other system, so nothing can be added. */
export class TicketClosedError extends ServiceRejectedError { override name = "TicketClosedError"; }
/** Someone allowed access to another account than the one they named. */
export class WrongAccountError extends Error { override name = "WrongAccountError"; }
/** Only an administrator of the other system can connect it. */
export class NotAdminError extends Error { override name = "NotAdminError"; }
