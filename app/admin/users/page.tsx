'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Loader2, RefreshCw, Search, Trash2, UserCheck, Users } from 'lucide-react';
import { toast } from 'sonner';
import { RoleGuard } from '@/components/role-guard';
import { Permission } from '@/lib/permissions';
import { useAuth } from '@/lib/hooks/useAuth';
import { isUnassigned } from '@/lib/rbac';
import { apiFetch } from '@/lib/api-config';

interface RoleInfo {
  id: string;
  name: string;
  department_id: string | null;
  departments?: { id: string; name: string } | null;
}

interface UserRole {
  id: string;
  removed_at?: string | null;
  roles: RoleInfo | null;
}

interface AdminUser {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  user_roles: UserRole[];
}

function getInitials(name: string | null, email: string) {
  if (name?.trim()) {
    return name
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }
  return email.slice(0, 2).toUpperCase();
}

export default function AdminUsersPage() {
  const { userProfile, loading: authLoading } = useAuth();
  const router = useRouter();

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [removing, setRemoving] = useState(false);
  const [userToRemove, setUserToRemove] = useState<AdminUser | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const snapshotRef = useRef<AdminUser[] | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!authLoading && userProfile && isUnassigned(userProfile)) {
      router.push('/welcome');
    }
  }, [authLoading, userProfile, router]);

  // Debounce search input → server query (not client-side filtering)
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setSearchQuery(searchInput.trim());
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchInput]);

  const loadUsers = useCallback(
    async (q: string) => {
      try {
        setLoading(true);
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        const url = `/api/users${params.toString() ? `?${params}` : ''}`;

        const res = await apiFetch(url, { cache: 'no-store', credentials: 'include' });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          if (res.status === 403) {
            router.push('/welcome');
            return;
          }
          throw new Error(data.error || 'Failed to load users');
        }

        const data = await res.json();
        setUsers(data.users || []);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : 'Failed to load users';
        toast.error(message);
        setUsers([]);
      } finally {
        setLoading(false);
      }
    },
    [router],
  );

  useEffect(() => {
    if (!authLoading && userProfile && !isUnassigned(userProfile)) {
      loadUsers(searchQuery);
    }
  }, [authLoading, userProfile, searchQuery, loadUsers]);

  const openRemoveDialog = (user: AdminUser) => {
    setUserToRemove(user);
    setConfirmOpen(true);
  };

  const handleConfirmRemove = async () => {
    if (!userToRemove) return;

    const target = userToRemove;
    snapshotRef.current = users;

    // Optimistic remove — rollback on failure
    setUsers((prev) => prev.filter((u) => u.id !== target.id));
    setConfirmOpen(false);
    setUserToRemove(null);
    setRemoving(true);

    try {
      const res = await apiFetch(`/api/users/${target.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to remove user');
      }
      toast.success(`${target.name || target.email} removed`);
      snapshotRef.current = null;
    } catch (e: unknown) {
      if (snapshotRef.current) {
        setUsers(snapshotRef.current);
        snapshotRef.current = null;
      }
      const message = e instanceof Error ? e.message : 'Failed to remove user';
      toast.error(message);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <RoleGuard requireAnyPermission={[Permission.MANAGE_USERS, Permission.MANAGE_USER_ROLES]}>
      <div className="container mx-auto space-y-6 p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Users</h1>
            <p className="text-muted-foreground mt-1">
              View users, search by name or email, and soft-remove role assignments
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link href="/admin/users/pending">
                <UserCheck className="mr-2 h-4 w-4" />
                Pending
              </Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => loadUsers(searchQuery)}
              disabled={loading || removing}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>

        <Card>
          <CardHeader className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-5 w-5" />
                  All users
                </CardTitle>
                <CardDescription>
                  Soft-remove sets <code className="text-xs">user_roles.removed_at</code> — profiles
                  are never deleted
                </CardDescription>
              </div>
              <div className="relative w-full sm:w-72">
                <Search className="text-muted-foreground absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
                <Input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search name or email…"
                  className="pl-9"
                  aria-label="Search users"
                />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex h-40 items-center justify-center">
                <Loader2 className="text-muted-foreground h-8 w-8 animate-spin" />
              </div>
            ) : users.length === 0 ? (
              <div className="text-muted-foreground flex h-40 flex-col items-center justify-center gap-2 text-sm">
                <Users className="h-8 w-8 opacity-40" />
                {searchQuery ? 'No users match your search' : 'No users found'}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-14">Avatar</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Roles</TableHead>
                    <TableHead className="w-24 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((user) => {
                    const roles = (user.user_roles || [])
                      .map((ur) => ur.roles)
                      .filter((r): r is RoleInfo => Boolean(r));
                    return (
                      <TableRow key={user.id}>
                        <TableCell>
                          <Avatar className="h-9 w-9">
                            <AvatarImage src={user.image || undefined} alt={user.name || user.email} />
                            <AvatarFallback>{getInitials(user.name, user.email)}</AvatarFallback>
                          </Avatar>
                        </TableCell>
                        <TableCell className="font-medium">{user.name || '—'}</TableCell>
                        <TableCell className="text-muted-foreground">{user.email}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {roles.length === 0 ? (
                              <span className="text-muted-foreground text-xs">No roles</span>
                            ) : (
                              roles.map((role) => (
                                <Badge key={role.id} variant="secondary">
                                  {role.name}
                                  {role.departments?.name ? ` · ${role.departments.name}` : ''}
                                </Badge>
                              ))
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-destructive hover:text-destructive"
                            onClick={() => openRemoveDialog(user)}
                            disabled={removing || user.id === userProfile?.id}
                            aria-label={`Remove ${user.name || user.email}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove user?</AlertDialogTitle>
              <AlertDialogDescription>
                This soft-removes role assignments for{' '}
                <strong>{userToRemove?.name || userToRemove?.email}</strong> by setting{' '}
                <code>user_roles.removed_at</code>. The profile is kept and can be reassigned later.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  handleConfirmRemove();
                }}
                disabled={removing}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {removing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Remove
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </RoleGuard>
  );
}
