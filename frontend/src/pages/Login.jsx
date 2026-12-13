import { useAuth } from '../auth';
import AuthShell from './AuthShell';

export default function Login() {
  const { login } = useAuth();
  return <AuthShell onSubmit={login} />;
}
