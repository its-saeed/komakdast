'use client';

import React, { createContext, useContext, useState, useCallback, ReactNode } from 'react';

interface InterviewSessionState {
  rolePrompt: string | null;
  sessionContext: string | null;
  defaultCaptureTargetId: string | null;
}

interface InterviewSessionContextType extends InterviewSessionState {
  startSession: (session: InterviewSessionState) => void;
  clearSession: () => void;
  setDefaultCaptureTargetId: (id: string | null) => void;
}

const EMPTY_SESSION: InterviewSessionState = {
  rolePrompt: null,
  sessionContext: null,
  defaultCaptureTargetId: null,
};

const InterviewSessionContext = createContext<InterviewSessionContextType | undefined>(undefined);

// Session-scoped state set once by the New Interview setup flow (role picked, optional
// extra context, optional default capture window) and read by Ask/screenshot calls and
// the Camera button for the remainder of that recording session.
export function InterviewSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<InterviewSessionState>(EMPTY_SESSION);

  const startSession = useCallback((next: InterviewSessionState) => {
    setSession(next);
  }, []);

  const clearSession = useCallback(() => {
    setSession(EMPTY_SESSION);
  }, []);

  // Lets the live capture preview (and any other mid-session UI) change just the
  // capture target without resetting rolePrompt/sessionContext - unlike startSession,
  // which replaces the whole session state at recording start.
  const setDefaultCaptureTargetId = useCallback((id: string | null) => {
    setSession(prev => ({ ...prev, defaultCaptureTargetId: id }));
  }, []);

  const value: InterviewSessionContextType = {
    ...session,
    startSession,
    clearSession,
    setDefaultCaptureTargetId,
  };

  return (
    <InterviewSessionContext.Provider value={value}>
      {children}
    </InterviewSessionContext.Provider>
  );
}

export function useInterviewSession() {
  const context = useContext(InterviewSessionContext);
  if (context === undefined) {
    throw new Error('useInterviewSession must be used within an InterviewSessionProvider');
  }
  return context;
}
