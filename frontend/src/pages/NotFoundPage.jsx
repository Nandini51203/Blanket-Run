import { Link } from 'react-router-dom';
import { Snowflake } from 'lucide-react';
import { Navbar } from '../components/layout/Navbar.jsx';

export function NotFoundPage() {
  return (
    <div className="min-h-screen bg-cream-50">
      <Navbar />
      <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-navy-900 text-ice-300">
          <Snowflake className="h-7 w-7" />
        </div>
        <h1 className="mt-5 text-3xl font-extrabold text-navy-950">Page Not Found</h1>
        <p className="mt-2 text-sm text-navy-600">
          The Blanket Run route you requested does not exist or has moved.
        </p>
        <Link to="/" className="btn-primary mt-6">
          Return Home
        </Link>
      </div>
    </div>
  );
}
