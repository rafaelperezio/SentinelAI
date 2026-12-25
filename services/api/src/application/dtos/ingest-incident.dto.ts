import { z } from 'zod';

export const IngestIncidentSchema = z.object({
    eventId: z.string().trim().min(1, 'eventId is required').max(128),
    source: z.string().trim().min(1, 'source is required').max(64),
    serviceName: z.string().trim().min(1, 'serviceName is required').max(100),
    severity: z.enum(['P1', 'P2', 'P3', 'P4']),
    title: z.string().trim().min(1, 'title is required').max(200),
    description: z.string().trim().min(1, 'description is required').max(4000),
    timestamp: z.iso.datetime({ message: 'timestamp must be a valid ISO-8601 date string' }),
    environment: z.string().trim().min(1).max(32).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});

export type IngestIncidentDto = z.infer<typeof IngestIncidentSchema>;