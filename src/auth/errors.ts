export class AuthzError extends Error {
  status = 403;
  constructor(message = "You do not have permission to do this") {
    super(message);
    this.name = "AuthzError";
  }
}

export class NotFoundError extends Error {
  status = 404;
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class SelfApprovalError extends AuthzError {
  constructor(message = "Approval must come from someone other than the person who submitted it") {
    super(message);
    this.name = "SelfApprovalError";
  }
}
