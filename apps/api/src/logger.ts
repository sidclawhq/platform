import pino from 'pino';

// Keep only operational metadata. Never serialize request, response, error,
// provider, user or tenant objects. Callers supply static message labels.
export function logOptions(environment: string) {
  return {
    level: environment === 'production' ? 'info' : 'debug',
    base: null,
    formatters: {
      log(fields: Record<string, unknown>) {
        const safe: Record<string, string | number> = {};
        for (const key of ['statusCode', 'durationMs', 'count', 'signals']) {
          const value = fields[key];
          if (typeof value === 'number' && Number.isFinite(value)) safe[key] = value;
        }
        const method = fields['method'];
        if (typeof method === 'string' && /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(method)) {
          safe['method'] = method;
        }
        const job = fields['job'];
        if (typeof job === 'string' && /^[a-z_]{1,40}$/.test(job)) safe['job'] = job;
        return safe;
      },
    },
    // Prevent Pino from deriving a message from an Error when no label was supplied.
    hooks: {
      logMethod(args, method) {
        const [fields, label] = args;
        if (typeof fields === 'string') return method.call(this, fields);
        return method.call(this, fields ?? {}, typeof label === 'string' ? label : 'Application event');
      },
    },
  } satisfies pino.LoggerOptions;
}

export const logger = pino(logOptions(process.env['NODE_ENV'] ?? 'development'));
