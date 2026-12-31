import { createContext } from 'react';
import type { ChatPreview } from './artifact-cards.js';

export const OpenChatPreview = createContext<((target: ChatPreview) => void) | undefined>(
  undefined,
);
