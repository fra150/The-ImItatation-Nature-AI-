import { useAuth } from '../auth';
import AuthShell from './AuthShell';

export default function Register() {
  const { register } = useAuth();
  return (
    <AuthShell
      registration
      onSubmit={(username, password) => register(username, password, 'viewer')}
    />
  );
}
