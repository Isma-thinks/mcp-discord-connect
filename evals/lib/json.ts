// Small shared helpers for the eval code: JSON objects, case-insensitive patterns, JSON files.
import { readFile } from "node:fs/promises";

export type JsonObject = Record<string, unknown>;

/** A plain (non-array, non-null) object. */
export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Case patterns are always case-insensitive. Throws for an invalid source (the case schema rejects those earlier). */
export function ciRegex(source: string): RegExp {
  return new RegExp(source, "i");
}

/** Parses a JSON file. The caller states the expected shape; the eval files are written by the runner itself. */
export async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}
