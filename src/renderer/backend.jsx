import React, { createContext, useContext } from 'react';

const BackendContext = createContext(null);

export function BackendProvider({ backend, children }) {
  return <BackendContext.Provider value={backend}>{children}</BackendContext.Provider>;
}

export function useBackend() {
  const backend = useContext(BackendContext);
  if (!backend) throw new Error('Application backend is unavailable');
  return backend;
}
