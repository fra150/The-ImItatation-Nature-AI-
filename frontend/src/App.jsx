import Brand from './components/Brand';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './auth';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import Ops from './pages/Ops';

function Protected({ children }) {
  const { token } = useAuth();
  const valid = typeof token === 'string' && token !== 'undefined' && token.split('.').length === 3;
  return valid ? children : <Navigate to="/login" replace />;
}

export default function App() {
  const { initializing } = useAuth();

  // Al boot il cookie HttpOnly viene scambiato con un access token: evitare un
  // redirect a /login prima che il restore sia concluso.
  if (initializing) {
    return (
      <div className="na-boot" role="status"><Brand /><span>Caricamento sessione…</span></div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route
        path="/"
        element={
          <Protected>
            <Dashboard />
          </Protected>
        }
      />
      <Route
        path="/ops/*"
        element={
          <Protected>
            <Ops />
          </Protected>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
