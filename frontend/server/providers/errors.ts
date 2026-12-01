export class ProviderError extends Error {
  public readonly kind: string;
  public readonly statusCode: number;
  public readonly retryable: boolean;

  constructor(kind: string, message: string, statusCode = 502, retryable = false) {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export class ProviderTimeoutError extends ProviderError {
  constructor(message = 'Перевищено час очікування відповіді AI-сервісу.', retryable = true) {
    super('provider_timeout', message, 504, retryable);
  }
}

export class ProviderRateLimitError extends ProviderError {
  constructor(message = 'Досягнуто ліміт запитів до AI-провайдера.', retryable = true) {
    super('rate_limit', message, 429, retryable);
  }
}

export class ProviderUnavailableError extends ProviderError {
  constructor(message = 'AI-сервіс тимчасово недоступний.', retryable = true) {
    super('provider_unavailable', message, 503, retryable);
  }
}

export class ProviderInvalidResponseError extends ProviderError {
  constructor(message = 'AI-сервіс повернув некоректну відповідь.', retryable = false) {
    super('invalid_response', message, 502, retryable);
  }
}

export class ProviderBudgetExceededError extends ProviderError {
  constructor(message = 'Денний ліміт AI-запитів або бюджет вичерпано.') {
    super('budget_exceeded', message, 429, false);
  }
}

export class ProviderAuthenticationError extends ProviderError {
  constructor(message = 'Помилка автентифікації AI-провайдера.') {
    super('authentication_error', message, 401, false);
  }
}

export class ProviderBadRequestError extends ProviderError {
  constructor(message = 'Некоректний запит до AI-провайдера.') {
    super('bad_request', message, 400, false);
  }
}
