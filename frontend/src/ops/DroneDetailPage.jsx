import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import DroneHistory from '../components/DroneHistory';
import { errorMessage, fmtDateTime, timeAgo } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import ConfirmDialog from './fleet/ConfirmDialog';
import DroneAssignment from './fleet/DroneAssignment';
import { DroneStatusBadge, OnlineBadge } from './fleet/DroneBadges';
import DroneCommandPanel from './fleet/DroneCommandPanel';
import DroneFormModal from './fleet/DroneFormModal';
import DroneTelemetry from './fleet/DroneTelemetry';
import {
  deleteDrone,
  deleteDroneErrorMessage,
  droneAreaName,
  droneSubtitle,
  droneTitle,
  fetchAreas,
  fetchDroneDetail,
  isDroneOnline,
  lastSeenAt,
  latestTelemetry,
} from './fleet/fleetApi';
import './fleet/fleet.css';

export default function DroneDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';
  const canDelete = user?.role === 'admin';

  const [detail, setDetail] = useState(null);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [notice, setNotice] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const requestRef = useRef(0);

  const load = useCallback(
    async (silent = false) => {
      const requestId = ++requestRef.current;
      if (!silent) {
        setLoading(true);
        setError('');
        setNotFound(false);
      }
      try {
        const [payload, areaList] = await Promise.all([
          fetchDroneDetail(id),
          fetchAreas().catch(() => []),
        ]);
        if (requestId !== requestRef.current) return;
        setDetail(payload);
        setAreas(areaList);
        setError('');
        setNotFound(false);
      } catch (loadError) {
        if (requestId !== requestRef.current) return;
        if (loadError?.notFound) {
          setNotFound(true);
          setDetail(null);
        } else {
          setError(errorMessage(loadError));
        }
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    setDetail(null);
    setNotice('');
    setEditOpen(false);
    setDeleteOpen(false);
    load(false);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  useRealtimeRefresh(() => load(true));

  const drone = detail?.drone || null;
  const telemetry = detail?.telemetry || [];
  const latest = latestTelemetry(telemetry);
  const assignedFire = detail?.assignedFire || null;
  const activeMission = detail?.activeMission || null;
  const areaName = drone ? droneAreaName(drone, areas) : '';
  const seen = drone ? lastSeenAt(drone, latest) : null;

  function handleSaved() {
    setEditOpen(false);
    setNotice('Drone aggiornato.');
    load(true);
  }

  async function confirmDelete() {
    if (!drone) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await deleteDrone(drone.id);
      navigate('/ops/fleet', { replace: true });
    } catch (deleteFailure) {
      setDeleteError(deleteDroneErrorMessage(deleteFailure));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="ops-page">
      <Link className="fleet-back" to="/ops/fleet">
        <ArrowLeft size={17} aria-hidden="true" /> Torna alla flotta
      </Link>

      {loading ? (
        <div className="ops-loading">Caricamento del drone…</div>
      ) : notFound ? (
        <div className="ops-empty">
          <p>
            <strong>Drone non trovato.</strong>
          </p>
          <p className="ops-help">
            Il mezzo potrebbe essere stato eliminato oppure l’identificativo nell’URL non è valido.
          </p>
          <div className="fleet-empty-actions">
            <Link className="ops-btn" to="/ops/fleet">
              Torna alla flotta
            </Link>
          </div>
        </div>
      ) : !drone ? (
        <div className="ops-error">
          <p>Impossibile caricare il drone: {error || 'dati non disponibili.'}</p>
          <button type="button" className="ops-btn" onClick={() => load(false)}>
            Riprova
          </button>
        </div>
      ) : (
        <>
          <div className="ops-page-head">
            <div>
              <h1 className="ops-title">{droneTitle(drone)}</h1>
              <p className="ops-subtitle">
                {droneSubtitle(drone)}
                {areaName ? ` · ${areaName}` : ''}
              </p>
            </div>
            <div className="ops-actions">
              {canEdit && (
                <Link
                  className="ops-btn ops-btn-primary"
                  to={`/ops/missions/new?droneId=${encodeURIComponent(drone.id)}`}
                >
                  + Nuova missione
                </Link>
              )}
              {canEdit && (
                <button type="button" className="ops-btn" onClick={() => setEditOpen(true)}>
                  Modifica
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  className="ops-btn ops-btn-danger"
                  onClick={() => {
                    setDeleteError('');
                    setDeleteOpen(true);
                  }}
                >
                  Elimina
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
              <p>Aggiornamento non riuscito: {error}</p>
              <button type="button" className="ops-btn" onClick={() => load(true)}>
                Riprova
              </button>
            </div>
          )}

          <div className="fleet-detail-tags">
            <DroneStatusBadge status={drone.status} />
            <OnlineBadge online={isDroneOnline(drone)} />
            {areaName && <span className="ops-badge is-muted">{areaName}</span>}
            <span className="ops-help">
              Ultimo contatto: {seen ? `${timeAgo(seen)} · ${fmtDateTime(seen)}` : 'mai'}
            </span>
          </div>

          {detail?.partial && (
            <p className="ops-help">
              Dettaglio esteso non disponibile: telemetria storica, missione e incendio provengono
              dall’elenco flotta.
            </p>
          )}

          <div className="ops-grid ops-grid-2">
            <DroneTelemetry drone={drone} latest={latest} areas={areas} />
            <DroneAssignment drone={drone} assignedFire={assignedFire} activeMission={activeMission} />
          </div>

          <DroneCommandPanel
            drone={drone}
            assignedFire={assignedFire}
            latest={latest}
            canCommand={canEdit}
            onChanged={() => load(true)}
          />

          <DroneHistory drones={[drone]} />

          {editOpen && (
            <DroneFormModal
              mode="edit"
              drone={drone}
              onClose={() => setEditOpen(false)}
              onSaved={handleSaved}
            />
          )}

          {deleteOpen && (
            <ConfirmDialog
              title="Elimina drone"
              confirmLabel="Elimina drone"
              tone="danger"
              busy={deleteBusy}
              error={deleteError}
              onCancel={() => {
                if (!deleteBusy) {
                  setDeleteOpen(false);
                  setDeleteError('');
                }
              }}
              onConfirm={confirmDelete}
            >
              <p>
                Eliminare definitivamente il drone <strong>{droneTitle(drone)}</strong>?
              </p>
              <p className="ops-help">
                L’operazione non è reversibile. Se il drone è assegnato a un incendio o a una missione
                attiva, il server rifiuterà la richiesta.
              </p>
            </ConfirmDialog>
          )}
        </>
      )}
    </div>
  );
}
