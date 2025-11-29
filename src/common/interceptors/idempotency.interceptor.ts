import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  BadRequestException,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { Request } from 'express';

/**
 * IdempotencyInterceptor - Ensures duplicate requests return the same response
 *
 * Features:
 * 1. Supports X-Idempotency-Key header (industry standard like Stripe)
 * 2. Falls back to body.idempotencyKey for backward compatibility
 * 3. Caches responses to return exact same response for duplicates
 * 4. Works across multiple API instances when using shared cache (Redis)
 *
 * Note: Currently uses in-memory cache. For production with multiple instances,
 * replace with Redis cache.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  // In-memory cache for responses (replace with Redis for multi-instance)
  // Key: idempotencyKey, Value: { response, timestamp }
  private readonly responseCache = new Map<
    string,
    { response: unknown; timestamp: number }
  >();

  // Cache TTL: 24 hours (in milliseconds)
  private readonly CACHE_TTL = 24 * 60 * 60 * 1000;

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();

    // Only apply to POST requests (write operations)
    if (request.method !== 'POST') {
      return next.handle();
    }

    // Get idempotency key from header or body
    const idempotencyKey = this.extractIdempotencyKey(request);

    if (!idempotencyKey) {
      throw new BadRequestException(
        'Idempotency key is required. Provide X-Idempotency-Key header or idempotencyKey in body.',
      );
    }

    // Inject idempotency key into body for service layer (ensures consistency)
    request.body.idempotencyKey = idempotencyKey;

    // Check if we have a cached response
    const cached = this.getCachedResponse(idempotencyKey);
    if (cached) {
      // Return cached response immediately
      return of(cached);
    }

    // Proceed with request and cache the response
    return next.handle().pipe(
      tap((response) => {
        this.cacheResponse(idempotencyKey, response);
      }),
    );
  }

  /**
   * Extract idempotency key from request
   * Priority: Header > Body
   */
  private extractIdempotencyKey(request: Request): string | null {
    // Check header first (industry standard)
    const headerKey = request.headers['x-idempotency-key'];
    if (headerKey && typeof headerKey === 'string') {
      return headerKey;
    }

    // Fall back to body
    const body = request.body as Record<string, unknown> | undefined;
    const bodyKey = body?.idempotencyKey;
    if (bodyKey && typeof bodyKey === 'string') {
      return bodyKey;
    }

    return null;
  }

  /**
   * Get cached response if exists and not expired
   */
  private getCachedResponse(key: string): unknown {
    const cached = this.responseCache.get(key);

    if (!cached) {
      return null;
    }

    // Check if cache has expired
    if (Date.now() - cached.timestamp > this.CACHE_TTL) {
      this.responseCache.delete(key);
      return null;
    }

    return cached.response;
  }

  /**
   * Cache the response
   */
  private cacheResponse(key: string, response: unknown): void {
    this.responseCache.set(key, {
      response,
      timestamp: Date.now(),
    });

    // Clean up old entries periodically (simple approach)
    this.cleanupExpiredEntries();
  }

  /**
   * Remove expired entries from cache
   * Called periodically to prevent memory leaks
   */
  private cleanupExpiredEntries(): void {
    const now = Date.now();

    // Only cleanup if cache is getting large
    if (this.responseCache.size > 1000) {
      for (const [key, value] of this.responseCache.entries()) {
        if (now - value.timestamp > this.CACHE_TTL) {
          this.responseCache.delete(key);
        }
      }
    }
  }
}
