import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import './App.css';
import Front from './frontpage';
import Dashboard from './dashboard';
import Addstudent from './Addstudent';
import Enrolled from './Enrolled';
import Signin from './signin';
import Period from './period';
import { ToastProvider } from './toast';
import RequireAdmin from './RequireAdmin';
function App() {
  return (
    <ToastProvider>
    <Router>
  <Routes>
    <Route path="/" element={<Front />} />
    <Route path="/admin" element={<Signin />} />
    {/* Old login address keeps working */}
    <Route path="/Signin" element={<Navigate to="/admin" replace />} />
    <Route path="/dashboard" element={<RequireAdmin><Dashboard /></RequireAdmin>} />
    <Route path="/Addstudent" element={<RequireAdmin><Addstudent/></RequireAdmin>}/>
    <Route path="/Enrolled" element={<RequireAdmin><Enrolled/></RequireAdmin>}/>
    <Route path="/Period" element={<RequireAdmin><Period/></RequireAdmin>}/>
  </Routes>
</Router>
    </ToastProvider>
  );
}

export default App;
