export class BankingError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number = 400,
    code: string = "BANKING_ERROR",
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "BankingError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
