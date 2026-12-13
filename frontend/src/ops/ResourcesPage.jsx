import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import useRealtimeRefresh from './useRealtimeRefresh';
import AreasPanel from './resources/AreasPanel';
import SensorsPanel from './resources/SensorsPanel';
import UsersPanel from './resources/UsersPanel';
import './resources/resources.css';

const BASE_TABS = [
  { key: 'areas', label: 'Aree' },
  { key: 'sensors', label: 'Sensori' },
];

export default function ResourcesPage() {
  const { user } = useAuth();
  const role = user?.role || 'viewer';
  const isAdmin = role === 'admin';
  const canMutate = isAdmin || role === 'operator';

  const [params, setParams] = useSearchParams();
  const tab = ['sensors', 'users'].includes(params.get('tab')) ? params.get('tab') : 'areas';
  const [refreshKey, setRefreshKey] = useState(0);

  // Aree e sensori possono cambiare durante un'operazione: ricarica la tab
  // attiva quando la console riceve eventi operativi.
  useRealtimeRefresh(() => setRefreshKey((value) => value + 1));

  useEffect(() => {
    if (!isAdmin && tab === 'users') setParams({}, { replace: true });
  }, [isAdmin, tab, setParams]);

  const tabs = isAdmin ? [...BASE_TABS, { key: 'users', label: 'Utenti' }] : BASE_TABS;
  const activeTab = !isAdmin && tab === 'users' ? 'areas' : tab;

  return (
    <div className="ops-page">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Risorse</h1>
          <p className="ops-subtitle">
            Aree operative, sensori sul campo e account della console.
          </p>
        </div>
        <div className="ops-actions">
          {!canMutate ? <span className="ops-badge is-muted">Sola lettura</span> : null}
          <button
            type="button"
            className="ops-btn ops-btn-ghost"
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            Aggiorna
          </button>
        </div>
      </div>

      <div className="ops-tabs" role="tablist" aria-label="Risorse">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`resources-tab-${item.key}`}
            aria-selected={activeTab === item.key}
            className={`ops-tab${activeTab === item.key ? ' active' : ''}`}
            onClick={() => setParams({ tab: item.key })}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        className="ops-res-panel"
        role="tabpanel"
        id={`resources-panel-${activeTab}`}
        aria-labelledby={`resources-tab-${activeTab}`}
      >
        {activeTab === 'areas' ? (
          <AreasPanel canMutate={canMutate} refreshKey={refreshKey} />
        ) : null}
        {activeTab === 'sensors' ? (
          <SensorsPanel canMutate={canMutate} refreshKey={refreshKey} />
        ) : null}
        {activeTab === 'users' && isAdmin ? (
          <UsersPanel canMutate={isAdmin} refreshKey={refreshKey} />
        ) : null}
      </div>
    </div>
  );
}
