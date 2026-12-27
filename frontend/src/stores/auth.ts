import { activeTranslator } from '@/i18n/active';
import { create } from 'zustand';
import { getErrorMessage } from '@/lib/errorMessages';
import { persist, createJSONStorage } from 'zustand/middleware';
import { authApi, setAccessToken, setTenantSlug, getTenantSlug, getAccessToken } from '@/lib/api';

interface User {
  id: string;
  email: string;
  name: string;
  tenantSlug: string;
  roles: string[];
  permissions?: string[];
}

interface AuthState {
  user: User | null;
  tenantSlug: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  error: string | null;
  _hasHydrated: boolean;

  /** Resolves to the signed-in account, so the caller can send it to the right home. */
  login: (tenant: string, email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  clearError: () => void;
  setHasHydrated: (state: boolean) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      tenantSlug: null,
      isLoading: false, // Start with false - will be set to true only during actual auth operations
      isAuthenticated: false,
      error: null,
      _hasHydrated: false,

      setHasHydrated: (state: boolean) => {
        set({ _hasHydrated: state });
      },

      login: async (tenant: string, email: string, password: string) => {
        set({ isLoading: true, error: null });
        try {
          const response = await authApi.login(tenant, email, password);
          setAccessToken(response.accessToken);
          setTenantSlug(tenant);

          set({
            user: { ...response.user, tenantSlug: tenant },
            tenantSlug: tenant,
            isAuthenticated: true,
            isLoading: false,
          });
          return response.user as User;
        } catch (error: unknown) {
          const message = error && typeof error === 'object' && 'isAxiosError' in error
            ? getErrorMessage(error)
            : error instanceof Error ? error.message : activeTranslator('errors.client')('loginFailed');
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      logout: async () => {
        set({ isLoading: true });
        try {
          await authApi.logout();
        } catch {
          // Ignore logout errors
        } finally {
          setAccessToken(null);
          setTenantSlug(null);
          set({
            user: null,
            tenantSlug: null,
            isAuthenticated: false,
            isLoading: false,
          });
        }
      },

      checkAuth: async () => {
        const tenant = get().tenantSlug || getTenantSlug();
        if (!tenant) {
          set({ user: null, tenantSlug: null, isAuthenticated: false, isLoading: false });
          return;
        }
        const previouslySignedIn = get().isAuthenticated && !!getAccessToken();
        if (!previouslySignedIn) set({ isLoading: true });
        try {
          const user = await authApi.me();
          if (getTenantSlug() !== tenant) return;
          set({ user: { ...user, tenantSlug: tenant }, tenantSlug: tenant, isAuthenticated: true, isLoading: false });
        } catch (error) {
          if (getTenantSlug() && getTenantSlug() !== tenant) return;
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (!previouslySignedIn || status === 401 || status === 403) {
            set({ user: null, tenantSlug: null, isAuthenticated: false, isLoading: false });
          } else {
            set({ isLoading: false });
          }
        }
      },

      clearError: () => set({ error: null }),
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => window.localStorage),
      partialize: (state) => ({
        user: state.user,
        tenantSlug: state.tenantSlug,
        isAuthenticated: state.isAuthenticated,
      }),
      onRehydrateStorage: () => (state, error) => {
        // When store has rehydrated from storage, mark as hydrated
        if (error) {
          console.error('Auth store hydration error:', error);
        }
        if (state) {
          state.setHasHydrated(true);
        }
      },
    }
  )
);

export function usePermission(permission: string) {
  return useAuthStore(state => Boolean(state.user?.roles.includes('admin') || state.user?.permissions?.includes(permission)));
}
