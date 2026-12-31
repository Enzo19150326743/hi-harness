import { z } from 'zod';
import type { Page, RequestContext } from './common.js';

export interface SessionReferenceSource {
  id: string;
  label: string;
  urlOrigins?: string[];
  iconUrl?: string;
  /** Originating Runtime profile. By default only offer it in chats using that profile. */
  profileId?: string;
  /** This source can also be quoted from other profiles available to the same caller. */
  crossProfile?: boolean;
  hasProjects?: boolean;
  searchable?: boolean;
}
export interface SessionReferenceItem {
  id: string;
  title: string;
  updatedAt?: string;
  /** Source-owned project identity and display name, when the conversation belongs to a project. */
  project?: SessionReferenceProject;
}
export interface SessionReferenceProject {
  id: string;
  name: string;
}
export interface SessionReferenceProjectPage extends Page<SessionReferenceItem> {
  project: SessionReferenceProject | null;
}
export interface PreparedSessionReference extends SessionReferenceItem {
  sourceId: string;
  sourceLabel: string;
  /** Original user-provided URL, for copy/open only; excluded from model materials. */
  sourceUrl?: string;
  iconUrl?: string;
  /** Frozen, credential-free supplementary model input. */
  contextText: string;
}
export interface SessionReferenceProvider extends SessionReferenceSource {
  /** Optional catalog hint. Access to list and read is authorized independently. */
  isAvailable?(): Promise<boolean>;
  list(
    query: string,
    cursor?: string,
    options?: { signal?: AbortSignal },
  ): Promise<Page<SessionReferenceItem>>;
  projects?(input: SessionReferenceProjectsQuery): Promise<SessionReferenceProjectPage[]>;
  read(input: { id?: string; url?: string }): Promise<SessionReferenceItem & { content: string }>;
}
export interface SessionReferenceService {
  preview(context: RequestContext, id: string): Promise<{ content: string }>;
  sources(context: RequestContext): Promise<SessionReferenceSource[]>;
  list(
    context: RequestContext,
    input: { sourceId: string; query?: string; cursor?: string },
    options?: { signal?: AbortSignal },
  ): Promise<Page<SessionReferenceItem>>;
  projects(
    context: RequestContext,
    input: SessionReferenceProjectsInput,
  ): Promise<SessionReferenceProjectPage[]>;
  prepare(
    context: RequestContext,
    input: { sourceId: string; id?: string; url?: string },
  ): Promise<PreparedSessionReference>;
}

const sourceInput = { sourceId: z.string().min(1).max(200) };
export const SessionReferenceListSchema = z.strictObject({
  ...sourceInput,
  query: z.string().max(200).optional(),
  cursor: z.string().max(2000).optional(),
});
export const SessionReferenceProjectsSchema = z
  .strictObject({
    ...sourceInput,
    query: z.string().max(200).optional(),
    projectId: z.string().min(1).max(1000).nullable().optional(),
    cursor: z.string().min(1).max(1000).optional(),
  })
  .refine(({ cursor, projectId }) => (cursor === undefined) === (projectId === undefined));
export type SessionReferenceProjectsInput = z.infer<typeof SessionReferenceProjectsSchema>;
type SessionReferenceProjectsQuery = Omit<SessionReferenceProjectsInput, 'sourceId'>;

export const SessionReferencePrepareSchema = z
  .strictObject({
    ...sourceInput,
    id: z.string().min(1).max(1000).optional(),
    url: z.string().min(1).max(8192).optional(),
  })
  .refine((v) => Boolean(v.id) !== Boolean(v.url));

/** Presentation metadata only; sourceUrl may retain the original share link, never a snapshot path or conversation body. */
export const MessageReferencesSchema = z
  .array(
    z.strictObject({
      sourceUrl: z.string().max(8192).url().startsWith('https://').optional(),
      id: z.string().min(1).max(200),
      sourceId: z.string().min(1).max(200),
      sourceLabel: z.string().min(1).max(100),
      title: z.string().max(2000),
      iconUrl: z
        .string()
        .max(32768)
        .regex(/^(?:data:image\/png;base64,[A-Za-z0-9+/=]+|\/[A-Za-z0-9_-][A-Za-z0-9_./-]*)$/)
        .optional(),
    }),
  )
  .max(4);
export type MessageReference = z.infer<typeof MessageReferencesSchema>[number];
