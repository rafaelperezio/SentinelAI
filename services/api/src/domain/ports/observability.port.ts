export const OBSERVABILITY_PORT = Symbol('OBSERVABILITY_PORT');

export type MetricUnitType = 'Count' | 'Milliseconds';

export interface TraceOptions {
  metricName?: string;
  annotations?: Record<string, string | number | boolean>;
  metadata?: Record<string, unknown>;
}

export interface ObservabilityPort {
  getTraceId(): string | undefined;
  info(message: string, extra?: Record<string, unknown>): void;
  warn(message: string, extra?: Record<string, unknown>): void;
  error(message: string, extra?: Record<string, unknown>): void;
  addMetric(name: string, unit: MetricUnitType, value?: number): void;
  annotate(key: string, value: string | number | boolean): void;
  traceAsync<T>(
    operationName: string,
    fn: () => Promise<T>,
    options?: TraceOptions
  ): Promise<T>;
  flush(): void;
}