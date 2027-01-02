/**
 * "@/data" for the OnTime sync: the app's own API client (the same one the browser uses on the
 * Hostinger build), so attendance is written by the same service code as the Excel import.
 */
import { ApiDataSource } from "../../src/data/api";

export * from "../../src/data/datasource";
export type * from "../../src/data/types";

export const dataMode = "api" as const;
export const db = new ApiDataSource();
export const localDb = () => null;
