/** Failures are data at application boundaries; no provider or HTTP status leaks into a domain. */
export type DomainErrorCode =
  | "invalid_input"
  | "missing_information"
  | "conflict"
  | "unsupported"
  | "unexpected_failure";

export interface DomainIssue {
  readonly code: string;
  readonly message: string;
  readonly path: readonly (string | number)[];
}

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly issues?: readonly DomainIssue[];
}

export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainError };

export function domainSuccess<T>(value: T): DomainResult<T> {
  return { ok: true, value };
}

export function domainFailure(error: DomainError): DomainResult<never> {
  return { ok: false, error };
}
