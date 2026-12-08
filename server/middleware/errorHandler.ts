import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  API_VERSION,
  type ApiErrorCode,
  type ApiErrorEnvelope,
  type ApiPaginationMeta,
  type ApiSuccessEnvelope,
} from '../../src/lib/apiContracts.ts';

export class AppError extends Error {
  statusCode: number;
  code: ApiErrorCode;
  details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function getRequestId(req: Request): string {
  const existing = (req as Request & { requestId?: string }).requestId;
  if (existing) return existing;
  const headerId = req.header('x-request-id');
  const id = headerId && headerId.length <= 64 ? headerId : `req-${crypto.randomUUID()}`;
  (req as Request & { requestId?: string }).requestId = id;
  return id;
}

export function attachRequestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = getRequestId(req);
  res.setHeader('X-Request-Id', id);
  next();
}

export function sendSuccess<T>(
  req: Request,
  res: Response,
  data: T,
  statusCode = 200,
  options?: { pagination?: ApiPaginationMeta; idempotentReplay?: boolean }
): void {
  const payload: ApiSuccessEnvelope<T> = {
    ok: true,
    data,
    meta: {
      apiVersion: API_VERSION,
      requestId: getRequestId(req),
      timestamp: Date.now(),
      ...(options?.pagination ? { pagination: options.pagination } : {}),
      ...(options?.idempotentReplay ? { idempotentReplay: true } : {}),
    },
  };
  res.status(statusCode).json(payload);
}

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId = getRequestId(req);

  if (err instanceof AppError) {
    const body: ApiErrorEnvelope = {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      meta: {
        apiVersion: API_VERSION,
        requestId,
        timestamp: Date.now(),
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  const sqliteMsg = err instanceof Error ? err.message : String(err);
  const isConstraint =
    sqliteMsg.includes('FOREIGN KEY constraint failed') ||
    sqliteMsg.includes('UNIQUE constraint failed') ||
    sqliteMsg.includes('CHECK constraint failed');

  const body: ApiErrorEnvelope = {
    ok: false,
    error: {
      code: isConstraint ? 'CONFLICT' : 'INTERNAL_ERROR',
      message: isConstraint
        ? `Relational integrity constraint rejected operation: ${sqliteMsg}`
        : 'An unexpected internal error occurred.',
    },
    meta: {
      apiVersion: API_VERSION,
      requestId,
      timestamp: Date.now(),
    },
  };
  res.status(isConstraint ? 409 : 500).json(body);
}
