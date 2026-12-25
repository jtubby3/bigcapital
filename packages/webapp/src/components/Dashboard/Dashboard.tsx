import React from 'react';
import { Switch, Route } from 'react-router-dom';
import '@/style/pages/Dashboard/Dashboard.scss';
import DashboardProvider from './DashboardProvider';
import { DashboardSockets } from './DashboardSockets';
import GlobalHotkeys from './GlobalHotkeys';
import DashboardContent from '@/components/Dashboard/DashboardContent';
import DashboardDocumentTitle from '@/components/Dashboard/DashboardDocumentTitle';
import DashboardSplitPane from '@/components/Dashboard/DashboardSplitePane';
import DialogsContainer from '@/components/DialogsContainer';
import DrawersContainer from '@/components/DrawersContainer';
import PreferencesPage from '@/components/Preferences/PreferencesPage';
import { AlertsContainer } from '@/containers/AlertsContainer';
import { Sidebar } from '@/containers/Dashboard/Sidebar/Sidebar';
import { DashboardUniversalSearch } from '@/containers/UniversalSearch/DashboardUniversalSearch';

/**
 * Dashboard preferences.
 */
function DashboardPreferences() {
  return (
    <div className="dashboard-layout">
      <DashboardSplitPane>
        <Sidebar />
        <PreferencesPage />
      </DashboardSplitPane>
    </div>
  );
}

/**
 * Dashboard other routes.
 */
function DashboardAnyPage() {
  return (
    <div className="dashboard-layout">
      <DashboardSplitPane>
        <Sidebar />
        <DashboardContent />
      </DashboardSplitPane>
    </div>
  );
}

/**
 * Dashboard page.
 */
export default function Dashboard() {
  return (
    <DashboardProvider>
      <DashboardDocumentTitle />

      <Switch>
        <Route path="/preferences" component={DashboardPreferences} />
        <Route path="/" component={DashboardAnyPage} />
      </Switch>

      <DashboardSockets />
      <DashboardUniversalSearch />
      <GlobalHotkeys />
      <DialogsContainer />
      <DrawersContainer />
      <AlertsContainer />
    </DashboardProvider>
  );
}
