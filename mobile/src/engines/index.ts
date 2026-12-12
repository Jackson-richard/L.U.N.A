import type { EngineModule } from '@/core/types';
import { authService } from './auth/authService';
import { backgroundEngine } from './background/backgroundEngine';
import { handsFreeCoordinator } from './background/handsFreeCoordinator';
import { reminderScheduler } from './background/reminderScheduler';
import { cognitiveEngine } from './cognitive/cognitiveEngine';
import { conversationRepository } from './cognitive/conversationRepository';
import { clientToolBridge } from './cognitive/toolBridge';
import { domainEventBus } from './events/eventBus';
import { memoryEngine } from './memory/memoryEngine';
import { DEFAULT_MEMORY_PRIVACY_PREFERENCES } from './memory/privacyClient';
import {
  DEFAULT_BACKGROUND_PREFERENCES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  preferencesRepository,
} from './preferences/preferencesRepository';
import { proactiveEngine } from './proactive/proactiveEngine';
import { taskEngine } from './task/taskEngine';
import { voiceEngine } from './voice/voiceEngine';
import { workflowEngine } from './workflow/workflowEngine';

export const LUNA_ENGINES: readonly EngineModule[] = [
  cognitiveEngine,
  memoryEngine,
  proactiveEngine,
  voiceEngine,
  taskEngine,
  workflowEngine,
  backgroundEngine,
];

export {
  authService,
  backgroundEngine,
  clientToolBridge,
  cognitiveEngine,
  conversationRepository,
  DEFAULT_BACKGROUND_PREFERENCES,
  DEFAULT_MEMORY_PRIVACY_PREFERENCES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  domainEventBus,
  handsFreeCoordinator,
  memoryEngine,
  preferencesRepository,
  proactiveEngine,
  reminderScheduler,
  taskEngine,
  voiceEngine,
  workflowEngine,
};
