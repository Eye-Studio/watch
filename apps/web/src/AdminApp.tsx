import React from 'react';
import { AdminPage } from './admin/AdminPage';
import { useAdminRooms } from './admin/useAdminRooms';

const AdminApp: React.FC = () => {
  const {
    adminRooms,
    adminLoading,
    adminError,
    adminAuthDialogOpen,
    adminLogin,
    adminPassword,
    adminAuthHeader,
    setAdminLogin,
    setAdminPassword,
    fetchAdminRooms,
    handleAdminLogin,
    handleAdminKillRoom,
  } = useAdminRooms(true);

  return (
    <AdminPage
      rooms={adminRooms}
      loading={adminLoading}
      error={adminError}
      authDialogOpen={adminAuthDialogOpen}
      authHeader={adminAuthHeader}
      login={adminLogin}
      password={adminPassword}
      onLoginChange={setAdminLogin}
      onPasswordChange={setAdminPassword}
      onRefresh={() => {
        if (adminAuthHeader) {
          void fetchAdminRooms(adminAuthHeader);
        }
      }}
      onKillRoom={(roomId) => {
        void handleAdminKillRoom(roomId);
      }}
      onLogin={() => {
        void handleAdminLogin();
      }}
    />
  );
};

export default AdminApp;
