/**
 * File audit sink (`MCP_AUDIT_LOG`): appends one JSON line per tool call to a
 * file. The pipeline records metadata only (timestamp, tool, outcome, dry-run
 * flag, project id, caller id, and the argument and user hashes); never request
 * or response bodies, tokens, or field values. A write failure never fails the
 * tool call: it logs one warning until the cause is fixed.
 */

import { appendFile } from 'node:fs/promises';

import type { AuditEvent, AuditSink } from './extensions.js';

/** Reads the `MCP_AUDIT_LOG` value in a startup function. Unset or empty means the audit file is off. */
export function parseAuditLogPath(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

export interface FileAuditSinkOptions {
  /** Path of the audit file; the directory must already exist. */
  path: string;
  /** Logger for the one write-failure warning; defaults to console. */
  logger?: Pick<Console, 'warn'>;
}

export function createFileAuditSink(options: FileAuditSinkOptions): AuditSink {
  const logger = options.logger ?? console;
  let warned = false;
  // Writes are serialized so lines keep the record order even when calls overlap.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    record(event: AuditEvent): Promise<void> {
      const write = queue
        .then(() => appendFile(options.path, `${JSON.stringify(event)}\n`, 'utf8'))
        .catch(error => {
          if (!warned) {
            warned = true;
            logger.warn(`[WARN] MCP_AUDIT_LOG: audit events cannot be written to ${options.path} (${error instanceof Error ? error.message : String(error)}). The audit file stays incomplete until the cause is fixed.`);
          }
        });
      queue = write;
      return write;
    },
  };
}
