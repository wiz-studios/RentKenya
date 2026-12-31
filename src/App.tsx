import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import Layout from './components/Layout';
import Dashboard from './legacy-pages/Dashboard';
import Tenants from './legacy-pages/Tenants';
import Properties from './legacy-pages/Properties';
import PropertyDetails from './legacy-pages/PropertyDetails';
import Leases from './legacy-pages/Leases';
import SignIn from './legacy-pages/auth/SignIn';
import SignUp from './legacy-pages/auth/SignUp';

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <div>Loading...</div>;
  }

  if (!user) {
    return <Navigate to="/signin" />;
  }

  return <>{children}</>;
}

function App() {
  return (
    <Router>
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<SignUp />} />
        
        <Route
          path="/"
          element={
            <PrivateRoute>
              <Layout />
            </PrivateRoute>
          }
        >
          <Route index element={<Dashboard />} />
          <Route path="tenants" element={<Tenants />} />
          <Route path="properties" element={<Properties />} />
          <Route path="properties/:id" element={<PropertyDetails />} />
          <Route path="leases" element={<Leases />} />
        </Route>
      </Routes>
    </Router>
  );
}

export default App;