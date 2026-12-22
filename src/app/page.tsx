import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getUserBySessionToken, SESSION_COOKIE } from '@/lib/auth';
import { getProfile, listOrders, viewCart } from '@/lib/service';
import { Workspace, type WorkspaceProfile } from '@/components/Workspace';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const cookieStore = await cookies();
  const row = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!row) redirect('/login');

  const profile = await getProfile(row.user.id);
  const [cart, orders] = await Promise.all([viewCart(row.user.id), listOrders(row.user.id)]);
  const initialProfile: WorkspaceProfile = {
    name: row.user.name,
    email: row.user.email,
    diet: profile.diet,
    allergens: profile.allergens,
    city: profile.city,
    budget: profile.defaultBudget,
    address: profile.address,
  };

  return <Workspace initialProfile={initialProfile} initialCart={cart} initialOrders={orders} />;
}
