/**
 * How MCP tools are declared. A tool is a group of views; a view is one read (what used
 * to be one tool). Merging views that differ only by what they show keeps the tool list
 * short. To add a capability, add a view to the group file it belongs to in ./groups.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Context } from "../tools.js";

/**
 * What a view needs to run:
 * - public: no login (ESI public endpoints, zKillboard, EVE Ref). Safe to host for anyone.
 * - character: a logged-in character's token.
 * - local: files on the user's own PC (chat logs, saved settings).
 */
export type Access = "public" | "character" | "local";

type Shape = Record<string, z.ZodType>;

export interface View {
  access: Access;
  /** Name this view had as a tool of its own before 0.2.0. */
  legacyName?: string;
  title: string;
  description: string;
  args: Shape;
  /** Arguments that are optional in `args` (because another view shares them) but needed here. */
  required?: readonly string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (ctx: Context, args: any) => Promise<unknown>;
}

/** Declares a view with `run`'s arguments typed from `args`. */
export function view<S extends Shape>(v: Omit<View, "args" | "run"> & { args: S; run: (ctx: Context, args: z.infer<z.ZodObject<S>>) => Promise<unknown> }): View {
  return v;
}

export interface ToolGroup {
  name: string;
  title: string;
  /** One or two sentences on what the tool covers; the views' descriptions follow it. */
  intro: string;
  views: Record<string, View>;
  /** View used when the caller names none; without it `view` is a required argument. */
  defaultView?: string;
  /** A tool with one view and no `view` argument. */
  flat?: boolean;
}

/** A tool that is a single view: no `view` argument, the view's own title and description. */
export function single(name: string, v: View): ToolGroup {
  return { name, title: v.title, intro: v.description, views: { [name]: { legacyName: name, ...v } }, flat: true };
}

export interface RegisterOptions {
  /** Register only views with one of these access kinds (default: all). */
  access?: readonly Access[];
  /** Also register every renamed view under the tool name it had before 0.2.0. */
  legacy?: boolean;
}

/** Shared by every per-character view. */
export const characterArg = z.string().optional().describe("Character name; omit for all logged-in characters");

const ANNOTATIONS = { readOnlyHint: true, openWorldHint: true } as const;

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(err: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: (err as Error).message ?? String(err) }] };
}

const isOptional = (schema: z.ZodType) => schema.safeParse(undefined).success;

/** Parses the caller's arguments with the view's own schema; other views' arguments are dropped. */
function parseArgs(v: View, label: string, raw: Record<string, unknown>): Record<string, unknown> {
  const needed = [...Object.keys(v.args).filter((k) => !isOptional(v.args[k])), ...(v.required ?? [])];
  const missing = needed.filter((k) => raw[k] === undefined || raw[k] === null);
  if (missing.length) throw new Error(`${label} needs ${missing.join(", ")}.`);
  const parsed = z.object(v.args).safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${label}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}

/** The views of a group that pass the access filter. */
function allowedViews(group: ToolGroup, access?: readonly Access[]): [string, View][] {
  return Object.entries(group.views).filter(([, v]) => !access || access.includes(v.access));
}

/**
 * One flat input schema for a group: `view` plus every view's arguments. An argument
 * that not every view takes says which views use it. Throws when two views declare the
 * same argument differently: share one schema constant instead.
 */
export function mergedShape(group: ToolGroup, views: [string, View][]): Shape {
  const users = new Map<string, { schema: z.ZodType; views: string[]; required: string[] }>();
  for (const [viewName, v] of views) {
    for (const [arg, schema] of Object.entries(v.args)) {
      if (arg === "view") throw new Error(`${group.name}.${viewName}: "view" is reserved.`);
      const seen = users.get(arg);
      if (seen && seen.schema !== schema) throw new Error(`${group.name}: views declare "${arg}" differently; share one schema.`);
      const entry = seen ?? { schema, views: [], required: [] };
      entry.views.push(viewName);
      if (!isOptional(schema) || v.required?.includes(arg)) entry.required.push(viewName);
      users.set(arg, entry);
    }
  }

  const names = views.map(([n]) => n) as [string, ...string[]];
  const viewArg = z.enum(names).describe(`What to return: ${names.join(", ")}${group.defaultView ? ` (default ${group.defaultView})` : ""}`);
  const shape: Shape = { view: group.defaultView ? viewArg.optional() : viewArg };
  for (const [arg, u] of users) {
    const everywhere = u.views.length === views.length;
    if (everywhere && u.required.length === views.length) {
      shape[arg] = u.schema;
      continue;
    }
    // Says which views take the argument, unless every view does, and which of them need it.
    const sameSet = u.required.length === u.views.length;
    const notes = [
      everywhere || sameSet ? "" : `Used by view=${u.views.join(", ")}`,
      u.required.length ? `${everywhere || sameSet ? "R" : "r"}equired for view=${u.required.join(", ")}` : "",
    ].filter(Boolean);
    if (!notes.length) {
      shape[arg] = u.schema;
      continue;
    }
    const base = isOptional(u.schema) ? u.schema : u.schema.optional();
    shape[arg] = base.describe(`${(u.schema.description ?? arg).replace(/\.$/, "")}. ${notes.join("; ")}.`);
  }
  return shape;
}

function groupDescription(group: ToolGroup, views: [string, View][]): string {
  return [group.intro, "Views:", ...views.map(([name, v]) => `- ${name}: ${v.description}`)].join("\n");
}

type Handler = (args: Record<string, unknown>) => Promise<ReturnType<typeof result> | ReturnType<typeof failure>>;

/** McpServer.registerTool with the schema generics erased: the shapes here are built at run time. */
function register(server: McpServer, name: string, title: string, description: string, inputSchema: Shape, handler: Handler): void {
  (server.registerTool as (name: string, config: object, cb: Handler) => unknown)(
    name,
    { title, description, inputSchema, annotations: ANNOTATIONS },
    handler,
  );
}

const guarded = (fn: (args: Record<string, unknown>) => Promise<unknown>): Handler => async (args) => {
  try {
    return result(await fn(args ?? {}));
  } catch (err) {
    return failure(err);
  }
};

/** Registers every group as one MCP tool. Returns the tool names, in order. */
export function registerGroups(server: McpServer, ctx: Context, groups: readonly ToolGroup[], opts: RegisterOptions = {}): string[] {
  const registered: string[] = [];
  for (const group of groups) {
    const views = allowedViews(group, opts.access);
    if (!views.length) continue;
    if (group.flat) {
      const [, v] = views[0];
      register(server, group.name, v.title, v.description, v.args, guarded((args) => v.run(ctx, parseArgs(v, group.name, args))));
    } else {
      const byName = new Map(views);
      register(
        server,
        group.name,
        group.title,
        groupDescription(group, views),
        mergedShape(group, views),
        guarded((args) => {
          const name = (args.view as string | undefined) ?? group.defaultView;
          const v = name === undefined ? undefined : byName.get(name);
          if (!v) throw new Error(`${group.name} needs view: one of ${views.map(([n]) => n).join(", ")}.`);
          return v.run(ctx, parseArgs(v, `${group.name} view=${name}`, args));
        }),
      );
    }
    registered.push(group.name);
  }

  if (opts.legacy) {
    for (const group of groups) {
      for (const [viewName, v] of allowedViews(group, opts.access)) {
        if (!v.legacyName || registered.includes(v.legacyName)) continue;
        register(
          server,
          v.legacyName,
          `${v.title} (deprecated)`,
          `Deprecated, removed in the next release: use ${group.name} with view="${viewName}". ${v.description}`,
          v.args,
          guarded((args) => v.run(ctx, parseArgs(v, v.legacyName!, args))),
        );
        registered.push(v.legacyName);
      }
    }
  }
  return registered;
}

/** Old tool name -> where it lives now. `view` is absent when the tool kept its name and shape. */
export function legacyNames(groups: readonly ToolGroup[]): Record<string, { tool: string; view?: string }> {
  const out: Record<string, { tool: string; view?: string }> = {};
  for (const group of groups) {
    for (const [viewName, v] of Object.entries(group.views)) {
      if (v.legacyName) out[v.legacyName] = group.flat ? { tool: group.name } : { tool: group.name, view: viewName };
    }
  }
  return out;
}
