import { Routes, Route, Navigate } from 'react-router-dom';
import OpsLayout from '../ops/OpsLayout';
import OverviewPage from '../ops/OverviewPage';
import IncidentsPage from '../ops/IncidentsPage';
import IncidentDetailPage from '../ops/IncidentDetailPage';
import FleetPage from '../ops/FleetPage';
import DroneDetailPage from '../ops/DroneDetailPage';
import MissionsPage from '../ops/MissionsPage';
import MissionPlannerPage from '../ops/MissionPlannerPage';
import ResourcesPage from '../ops/ResourcesPage';
import ReportsPage from '../ops/ReportsPage';
import IncidentReportPage from '../ops/IncidentReportPage';

// Console operativa: routing annidato sotto /ops/* (vedi App.jsx).
export default function Ops() {
  return (
    <Routes>
      <Route element={<OpsLayout />}>
        <Route index element={<OverviewPage />} />
        <Route path="incidents" element={<IncidentsPage />} />
        <Route path="incidents/:id" element={<IncidentDetailPage />} />
        <Route path="fleet" element={<FleetPage />} />
        <Route path="fleet/:id" element={<DroneDetailPage />} />
        <Route path="missions" element={<MissionsPage />} />
        <Route path="missions/new" element={<MissionPlannerPage />} />
        <Route path="resources" element={<ResourcesPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="reports/incidents/:id" element={<IncidentReportPage />} />
        <Route path="*" element={<Navigate to="/ops" replace />} />
      </Route>
    </Routes>
  );
}
