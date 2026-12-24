import { ApiDataSource } from "./api";
import type { DataSource } from "./datasource";
import { LocalDataSource } from "./local/local";
import { createSupabaseDataSource } from "./supabase";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
// `vite build --mode api` (npm run build:hostinger) targets this app's own server.
const forced = ((import.meta.env.VITE_DATA_MODE as string | undefined) ?? (import.meta.env.MODE === "api" ? "api" : undefined))?.toLowerCase();

/**
 * - api: this app's Node.js server + MySQL (Hostinger), from `npm run build:hostinger`;
 * - supabase: when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY are configured;
 * - local: the browser demo (IndexedDB) otherwise.
 * Force with VITE_DATA_MODE=local|supabase|api.
 */
export const dataMode: "supabase" | "local" | "api" = forced === "local" ? "local" : forced === "api" ? "api" : url && key ? "supabase" : "local";

export const db: DataSource = dataMode === "api" ? new ApiDataSource() : dataMode === "supabase" ? createSupabaseDataSource(url!, key!) : new LocalDataSource();

export const localDb = (): LocalDataSource | null => (db instanceof LocalDataSource ? db : null);

export * from "./datasource";
export type * from "./types";
