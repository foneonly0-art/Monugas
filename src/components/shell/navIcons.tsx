import React from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Calculator,
  CheckSquare,
  ClipboardCheck,
  Compass,
  Database,
  FileText,
  History,
  Home,
  Layers,
  LayoutGrid,
  Lock,
  Search,
  Settings,
  Shield,
  Sprout,
  UserCheck,
  Users,
} from 'lucide-react';
import type { NavItemDefinition } from '../../lib/navigation';

export function renderNavIcon(iconKey: NavItemDefinition['iconKey'], className = 'h-4 w-4 shrink-0'): React.ReactNode {
  switch (iconKey) {
    case 'home':
      return <Home className={className} aria-hidden="true" />;
    case 'dashboard':
      return <BarChart3 className={className} aria-hidden="true" />;
    case 'apps':
      return <LayoutGrid className={className} aria-hidden="true" />;
    case 'locations':
      return <Compass className={className} aria-hidden="true" />;
    case 'planning':
      return <CheckSquare className={className} aria-hidden="true" />;
    case 'tasks':
      return <Activity className={className} aria-hidden="true" />;
    case 'approvals':
      return <ClipboardCheck className={className} aria-hidden="true" />;
    case 'm14':
      return <Sprout className={className} aria-hidden="true" />;
    case 'documents':
      return <FileText className={className} aria-hidden="true" />;
    case 'reports':
      return <BarChart3 className={className} aria-hidden="true" />;
    case 'agtools':
      return <Calculator className={className} aria-hidden="true" />;
    case 'hr':
      return <Users className={className} aria-hidden="true" />;
    case 'search':
      return <Search className={className} aria-hidden="true" />;
    case 'notifications':
      return <Bell className={className} aria-hidden="true" />;
    case 'profile':
      return <UserCheck className={className} aria-hidden="true" />;
    case 'storage':
      return <Database className={className} aria-hidden="true" />;
    case 'configuration':
      return <Settings className={className} aria-hidden="true" />;
    case 'users':
      return <Shield className={className} aria-hidden="true" />;
    case 'audit':
      return <History className={className} aria-hidden="true" />;
    case 'shield-lock':
      return <Lock className={className} aria-hidden="true" />;
    case 'module':
    default:
      return <Layers className={className} aria-hidden="true" />;
  }
}
