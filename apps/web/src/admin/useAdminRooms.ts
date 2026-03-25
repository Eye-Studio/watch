import { useCallback, useEffect, useState } from 'react';
import type { AdminRoomRecord } from '../types/watch';

interface UseAdminRoomsResult {
  adminRooms: AdminRoomRecord[];
  adminLoading: boolean;
  adminError: string | null;
  adminAuthDialogOpen: boolean;
  adminLogin: string;
  adminPassword: string;
  adminAuthHeader: string | null;
  setAdminLogin: React.Dispatch<React.SetStateAction<string>>;
  setAdminPassword: React.Dispatch<React.SetStateAction<string>>;
  setAdminAuthDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  fetchAdminRooms: (authHeader: string) => Promise<void>;
  handleAdminLogin: () => Promise<void>;
  handleAdminKillRoom: (targetRoomId: string) => Promise<void>;
}

export const useAdminRooms = (isAdminRoute: boolean): UseAdminRoomsResult => {
  const [adminRooms, setAdminRooms] = useState<AdminRoomRecord[]>([]);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminAuthDialogOpen, setAdminAuthDialogOpen] = useState(() => {
    if (!isAdminRoute) return false;
    return !window.sessionStorage.getItem('watch.adminAuth');
  });
  const [adminLogin, setAdminLogin] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminAuthHeader, setAdminAuthHeader] = useState<string | null>(
    () => window.sessionStorage.getItem('watch.adminAuth'),
  );

  const fetchAdminRooms = useCallback(async (authHeader: string) => {
    setAdminLoading(true);
    setAdminError(null);
    try {
      const response = await fetch('/api/admin/rooms', {
        headers: {
          Authorization: authHeader,
        },
      });
      if (response.status === 401) {
        throw new Error('Unauthorized');
      }
      if (!response.ok) {
        throw new Error(`Request failed: ${response.status}`);
      }
      const nextRooms = (await response.json()) as AdminRoomRecord[];
      setAdminRooms(nextRooms);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAdminError(message);
      if (message === 'Unauthorized') {
        setAdminAuthHeader(null);
        window.sessionStorage.removeItem('watch.adminAuth');
        setAdminAuthDialogOpen(true);
      }
    } finally {
      setAdminLoading(false);
    }
  }, []);

  const handleAdminLogin = useCallback(async () => {
    const header = `Basic ${window.btoa(`${adminLogin}:${adminPassword}`)}`;
    setAdminAuthHeader(header);
    window.sessionStorage.setItem('watch.adminAuth', header);
    setAdminAuthDialogOpen(false);
    await fetchAdminRooms(header);
  }, [adminLogin, adminPassword, fetchAdminRooms]);

  const handleAdminKillRoom = useCallback(
    async (targetRoomId: string) => {
      if (!adminAuthHeader) return;
      setAdminLoading(true);
      setAdminError(null);
      try {
        const response = await fetch(`/api/admin/rooms/${encodeURIComponent(targetRoomId)}/kill`, {
          method: 'POST',
          headers: {
            Authorization: adminAuthHeader,
          },
        });
        if (response.status === 401) {
          throw new Error('Unauthorized');
        }
        if (!response.ok) {
          throw new Error(`Kill failed: ${response.status}`);
        }
        await fetchAdminRooms(adminAuthHeader);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setAdminError(message);
      } finally {
        setAdminLoading(false);
      }
    },
    [adminAuthHeader, fetchAdminRooms],
  );

  useEffect(() => {
    if (!isAdminRoute || !adminAuthHeader) return;
    void fetchAdminRooms(adminAuthHeader);
  }, [adminAuthHeader, fetchAdminRooms, isAdminRoute]);

  return {
    adminRooms,
    adminLoading,
    adminError,
    adminAuthDialogOpen,
    adminLogin,
    adminPassword,
    adminAuthHeader,
    setAdminLogin,
    setAdminPassword,
    setAdminAuthDialogOpen,
    fetchAdminRooms,
    handleAdminLogin,
    handleAdminKillRoom,
  };
};
