import { createContext, useContext, useEffect, useState } from 'react';
import { apiService } from '../services/api.js';

const AppModeContext = createContext(null);

function resolveInitialMode() {
  const configured = (import.meta.env.VITE_APP_MODE || '').trim().toLowerCase();
  if (configured === 'production') return 'production';
  if (configured === 'demo') return 'demo';
  return import.meta.env.DEV ? 'demo' : 'production';
}

export function AppModeProvider({ children }) {
  const initialMode = resolveInitialMode();
  const [appMode, setAppMode] = useState(initialMode);
  const [modeLoaded, setModeLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    apiService
      .getPlatformStatus()
      .then((res) => {
        if (!active) return;
        const serverMode = res?.platformStatus?.appMode;
        // Defense in depth: if either frontend or backend is production, enforce production UI
        if (initialMode === 'production' || serverMode === 'production') {
          setAppMode('production');
        } else if (serverMode === 'demo') {
          setAppMode('demo');
        }
      })
      .catch(() => {
        // Never silently downgrade production mode to demo mode on error
      })
      .finally(() => {
        if (active) setModeLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [initialMode]);

  return (
    <AppModeContext.Provider
      value={{
        appMode,
        isDemoMode: appMode === 'demo',
        isProductionMode: appMode === 'production',
        modeLoaded
      }}
    >
      {children}
    </AppModeContext.Provider>
  );
}

export function useAppMode() {
  const ctx = useContext(AppModeContext);
  if (!ctx) throw new Error('useAppMode must be used inside AppModeProvider');
  return ctx;
}
