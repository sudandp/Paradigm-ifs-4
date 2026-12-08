import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useIsReportingManager } from '../../hooks/useIsReportingManager';

/**
 * Gate for the "My Team" area. Even when a role carries `view_my_team`,
 * the page is only for admins and actual reporting managers — not for
 * individual contributors. Nest this inside the existing permission-based
 * <ProtectedRoute> so both checks must pass.
 */
const ReportingManagerRoute: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { loading, isManager } = useIsReportingManager();

  // Wait for the reporting-chain check before deciding, to avoid flashing
  // /forbidden for a legitimate manager on first load.
  if (loading) return null;

  if (!isManager) {
    return <Navigate to="/forbidden" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

export default ReportingManagerRoute;
