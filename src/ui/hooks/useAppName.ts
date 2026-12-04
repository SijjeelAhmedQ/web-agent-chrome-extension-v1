import { useSyncExternalStore } from 'react';
import { appName, subscribeAppName } from '@/shared/appName';

/** The extension's name; the component shows a new one at once. */
export const useAppName = () => useSyncExternalStore(subscribeAppName, appName);
