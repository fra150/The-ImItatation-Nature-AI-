import { Plus, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth';
import { errorMessage } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import ConfirmDialog from './fleet/ConfirmDialog';
import DroneCard from './fleet/DroneCard';
import DroneFormModal from './fleet/DroneFormModal';
import FleetFilters from './fleet/FleetFilters';
import {
  deleteDrone,
  deleteDroneErrorMessage,
  fetchAreas,
  fetchDrones,
  isDroneOnline,
} from './fleet/fleetApi';
import './fleet/fleet.css';

const EMPTY_FILTERS = { q: '', status: '', online: '' };

export default function FleetPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';
  const canDelete = user?.role === 'admin';

  const [drones, setDrones] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const requestRef = useRef(0);

  const load = useCallback(async (silent = false) => {
    const requestId = ++requestRef.current;
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const [droneList, areaList] = await Promise.all([
        fetchDrones(),
        fetchAreas().catch(() => []),
      ]);
      if (requestId !== requestRef.current) return;
      setDrones(droneList);
      setAreas(areaList);
      setError('');
    } catch (loadError) {
      if (requestId !== requestRef.current) return;
      setError(errorMessage(loadError));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(false);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  useRealtimeRefresh(() => load(true));

  const filtered = useMemo(() => {
    const query = filters.q.trim().toLowerCase();
    return drones.filter((drone) => {
      if (filters.status && drone.status !== filters.status) return false;
      const online = isDroneOnline(drone);
      if (filters.online === 'online' && !online) return false;
      if (filters.online === 'offline' && online) return false;
      if (query) {
        const haystack = `${drone.model || ''} ${drone.identifier || ''}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [drones, filters]);

  const onlineCount = useMemo(() => drones.filter((drone) => isDroneOnline(drone)).length, [drones]);
  const filtersDirty = filters.q !== '' || filters.status !== '' || filters.online !== '';

  function handleSaved(mode) {
    setCreateOpen(false);
    setEditing(null);
    setNotice(mode === 'edit' ? 'Drone aggiornato.' : 'Drone aggiunto alla flotta.');
    load(true);
  }

  function requestDelete(drone) {
    setDeleteError('');
    setDeleting(drone);
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await deleteDrone(deleting.id);
      setDeleting(null);
      setNotice('Drone eliminato.');
      load(true);
    } catch (deleteFailure) {
      setDeleteError(deleteDroneErrorMessage(deleteFailure));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="ops-page fleet-page">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Flotta droni</h1>
          <p className="ops-subtitle">
            Stato, telemetria e gestione dei mezzi
            {!loading && drones.length
              ? ` · ${drones.length} in flotta, ${onlineCount} online`
              : '.'}
          </p>
        </div>
        <div className="ops-actions">
          {canEdit && (
            <button type="button" className="ops-btn ops-btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={17} aria-hidden="true" /> Aggiungi drone
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="fleet-notice is-ok" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="fleet-notice-close"
            onClick={() => setNotice('')}
            aria-label="Chiudi avviso"
          >
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="ops-error">
          <p>Impossibile caricare la flotta: {error}</p>
          <button type="button" className="ops-btn" onClick={() => load(false)}>
            Riprova
          </button>
        </div>
      )}

      <div className="ops-card">
        <div className="ops-card-head">
          <h2 className="flight-heading"><SlidersHorizontal size={19} aria-hidden="true" /> Filtri</h2>
          {!loading && (
            <span className="ops-help">
              {filtered.length} di {drones.length} droni
            </span>
          )}
        </div>
        <FleetFilters
          value={filters}
          onChange={setFilters}
          onReset={() => setFilters(EMPTY_FILTERS)}
          dirty={filtersDirty}
        />
      </div>

      {loading ? (
        <div className="ops-loading">Caricamento della flotta…</div>
      ) : error && drones.length === 0 ? null : filtered.length === 0 ? (
        <div className="ops-empty">
          <p>
            <strong>
              {drones.length === 0
                ? 'Nessun drone registrato nella flotta.'
                : 'Nessun drone corrisponde ai filtri selezionati.'}
            </strong>
          </p>
          <p className="ops-help">
            {drones.length === 0
              ? 'Aggiungi il primo drone per iniziare a pianificare le missioni.'
              : 'Modifica la ricerca o azzera i filtri per vedere tutti i mezzi.'}
          </p>
          <div className="fleet-empty-actions">
            {drones.length === 0 && canEdit ? (
              <button type="button" className="ops-btn ops-btn-primary" onClick={() => setCreateOpen(true)}>
                <Plus size={17} aria-hidden="true" /> Aggiungi drone
              </button>
            ) : (
              <button type="button" className="ops-btn" onClick={() => setFilters(EMPTY_FILTERS)}>
                Azzera filtri
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="fleet-card-grid">
          {filtered.map((drone) => (
            <DroneCard
              key={drone.id}
              drone={drone}
              areas={areas}
              canEdit={canEdit}
              canDelete={canDelete}
              onEdit={setEditing}
              onDelete={requestDelete}
            />
          ))}
        </div>
      )}

      {createOpen && (
        <DroneFormModal
          mode="create"
          onClose={() => setCreateOpen(false)}
          onSaved={() => handleSaved('create')}
        />
      )}

      {editing && (
        <DroneFormModal
          mode="edit"
          drone={editing}
          onClose={() => setEditing(null)}
          onSaved={() => handleSaved('edit')}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Elimina drone"
          confirmLabel="Elimina drone"
          tone="danger"
          busy={deleteBusy}
          error={deleteError}
          onCancel={() => {
            if (!deleteBusy) {
              setDeleting(null);
              setDeleteError('');
            }
          }}
          onConfirm={confirmDelete}
        >
          <p>
            Eliminare definitivamente il drone <strong>{deleting.identifier || deleting.model || `#${deleting.id}`}</strong>?
          </p>
          <p className="ops-help">
            L’operazione non è reversibile. Se il drone è assegnato a un incendio o a una missione attiva,
            il server rifiuterà la richiesta.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
