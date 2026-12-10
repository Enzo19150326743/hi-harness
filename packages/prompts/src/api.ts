export interface PromptDescriptor {
  id: string;
  version: string;
  status: 'draft' | 'reviewed';
  templatePath: string;
  variables: readonly string[];
}
export interface RenderPromptInput {
  id: string;
  version: string;
  variables: Readonly<Record<string, string>>;
  /** Omit instructions for user-facing output in a tool-restricted conversation. */
  requestOutputAvailable?: boolean;
}
export interface RenderedPrompt {
  id: string;
  version: string;
  text: string;
}
export interface PromptService {
  render(input: RenderPromptInput): Promise<RenderedPrompt>;
}
