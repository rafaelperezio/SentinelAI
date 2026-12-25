import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import { Tracer } from '@aws-lambda-powertools/tracer';
import type {
    MetricUnitType,
    ObservabilityPort,
    TraceOptions,
} from '../../domain/ports/observability.port.js';

export class AwsObservabilityAdapter implements ObservabilityPort {
    private readonly logger: Logger;
    private readonly metrics: Metrics;
    private readonly tracer: Tracer;

    constructor(
        serviceName = process.env['SERVICE_NAME'] ?? 'sentinel-api',
        namespace = process.env['METRICS_NAMESPACE'] ?? 'SentinelAI',
    ) {
        this.logger = new Logger({ serviceName });
        this.metrics = new Metrics({ namespace, serviceName });
        this.tracer = new Tracer({
            serviceName,
            captureHTTPsRequests: true,
        });
    }

    public getTraceId(): string | undefined {
        return this.tracer.getRootXrayTraceId();
    }

    public info(message: string, extra?: Record<string, unknown>): void {
        this.logger.info(message, {
            traceId: this.getTraceId(),
            ...extra,
        });
    }

    public warn(message: string, extra?: Record<string, unknown>): void {
        this.logger.warn(message, {
            traceId: this.getTraceId(),
            ...extra,
        });
    }

    public error(message: string, extra?: Record<string, unknown>): void {
        this.logger.error(message, {
            traceId: this.getTraceId(),
            ...extra,
        });
    }

    public addMetric(name: string, unit: MetricUnitType, value = 1): void {
        const mappedUnit =
            unit === 'Milliseconds' ? MetricUnit.Milliseconds : MetricUnit.Count;
        this.metrics.addMetric(name, mappedUnit, value);
    }

    public annotate(key: string, value: string | number | boolean): void {
        this.tracer.putAnnotation(key, value);
    }

    public async traceAsync<T>(
        operationName: string,
        fn: () => Promise<T>,
        options?: TraceOptions,
    ): Promise<T> {
        const parentSegment = this.tracer.getSegment();
        const subsegment = parentSegment?.addNewSubsegment(operationName);

        if (subsegment) {
            this.tracer.setSegment(subsegment);
        }

        const startTime = performance.now();

        try {
            if (options?.annotations) {
                for (const [k, v] of Object.entries(options.annotations)) {
                    subsegment?.addAnnotation(k, v);
                }
            }
            if (options?.metadata) {
                subsegment?.addMetadata(operationName, options.metadata);
            }

            const result = await fn();

            if (options?.metricName) {
                this.addMetric(
                    options.metricName,
                    'Milliseconds',
                    Math.round(performance.now() - startTime),
                );
            }

            return result;
        } catch (err) {
            subsegment?.addError(err as Error);
            throw err;
        } finally {
            subsegment?.close();
            if (parentSegment) {
                this.tracer.setSegment(parentSegment);
            }
        }
    }

    public flush(): void {
        this.metrics.publishStoredMetrics();
    }
}