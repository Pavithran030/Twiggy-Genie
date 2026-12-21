import type { ErrorCode } from "@twiggy/contracts";

export interface TwiggyErrorOptions {
  code: ErrorCode;
  message: string;
  httpStatus?: number;
  details?: Record<string, unknown>;
  suggestedAction?: string;
}

const DEFAULT_STATUS_BY_CODE: Record<ErrorCode, number> = {
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_ARGUMENT: 400,
  UNSUPPORTED_ALLERGEN: 400,
  DIET_VIOLATION: 422,
  ALLERGEN_CONFLICT: 422,
  RESTAURANT_CLOSED: 409,
  CITY_MISMATCH: 422,
  CART_EMPTY: 409,
  CART_RESTAURANT_CONFLICT: 409,
  BUDGET_EXCEEDED: 422,
  ETA_EXCEEDED: 422,
  STALE_CART: 409,
  STALE_QUOTE: 409,
  CONFIRMATION_REQUIRED: 409,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_USED: 409,
  HIGH_SPEND_APPROVAL_REQUIRED: 409,
  CANCELLATION_NOT_ALLOWED: 409,
  RATE_LIMITED: 429,
  TEMPORARY_FAILURE: 503,
  LLM_NOT_CONFIGURED: 503
};

export class TwiggyError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;
  readonly suggestedAction?: string;

  constructor(opts: TwiggyErrorOptions) {
    super(opts.message);
    this.name = "TwiggyError";
    this.code = opts.code;
    this.httpStatus = opts.httpStatus ?? DEFAULT_STATUS_BY_CODE[opts.code] ?? 400;
    this.details = opts.details;
    this.suggestedAction = opts.suggestedAction;
  }

  toPayload() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
      ...(this.suggestedAction ? { suggested_action: this.suggestedAction } : {})
    };
  }
}

export function toTwiggyError(err: unknown): TwiggyError {
  if (err instanceof TwiggyError) return err;
  return new TwiggyError({
    code: "TEMPORARY_FAILURE",
    message: "An unexpected internal error occurred. Please retry.",
    httpStatus: 500
  });
}
