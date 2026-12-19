import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiService } from '../services/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const token = sessionStorage.getItem('blanketrun_token');
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiService.getMe();
      setUser(res.user);
    } catch {
      sessionStorage.removeItem('blanketrun_token');
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const login = async (email, password) => {
    const res = await apiService.login({ email, password });
    sessionStorage.setItem('blanketrun_token', res.token);
    setUser(res.user);
    return res.user;
  };

  const demoLogin = async (email) => {
    const res = await apiService.demoLogin(email);
    sessionStorage.setItem('blanketrun_token', res.token);
    setUser(res.user);
    return res.user;
  };

  const register = async (payload) => {
    const res = await apiService.register(payload);
    sessionStorage.setItem('blanketrun_token', res.token);
    setUser(res.user);
    return res;
  };

  const logout = () => {
    sessionStorage.removeItem('blanketrun_token');
    setUser(null);
  };

  const updateSession = (nextToken, nextUser) => {
    if (nextToken) {
      sessionStorage.setItem('blanketrun_token', nextToken);
    }
    if (nextUser) {
      setUser(nextUser);
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, demoLogin, register, logout, refreshUser, setUser, updateSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
