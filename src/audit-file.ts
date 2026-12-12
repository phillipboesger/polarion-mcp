/**
 * File audit sink (`MCP_AUDIT_LOG`): appends one JSON line per tool call to a
 * file. The pipeline records metadata only (timestamp, tool, outcome, dry-run
 * flag, project id, caller id, and the argument and user hashes); never request
 * or response bodies, tokens, or field values. The file is created with
 * owner-only permissions, a path that is not a regular file (a directory, a
 * device, a symlink) is refused, and a write failure never fails the tool call:
 * it logs one warning until the cause is fixed, then warns again if a later
 * write fails.
 */

import { open } from 'node:fs/promises';
import { constants, lstatSync } from 'node:fs';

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
  // Refuse at startup when the path exists and is not a regular file; a path
  // that does not exist yet is created by the first write.
  let existing: import('node:fs').Stats | undefined;
  try { existing = lstatSync(options.path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (existing && !existing.isFile()) throw new Error(`MCP_AUDIT_LOG path ${options.path} is not a regular file`);
  // Writes are serialized so lines keep the record order even when calls overlap.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    record(event: AuditEvent): Promise<void> {
      const write = queue
        .then(async () => {
          const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
          const file = await open(options.path, flags, 0o600);
          try {
            if (!(await file.stat()).isFile()) throw new Error(`${options.path} is not a regular file`);
            await file.appendFile(`${JSON.stringify(event)}\n`, 'utf8');
            warned = false;
          } finally {
            await file.close();
          }
        })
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
