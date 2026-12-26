import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { getUserBySessionToken, SESSION_COOKIE } from '@/lib/auth';
import { getGroupOrder, listCityDishesForGroup } from '@/lib/service/group-orders';
import { GroupOrderView } from '@/components/GroupOrderView';

export const dynamic = 'force-dynamic';

export default async function GroupOrderPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  let group;
  try {
    group = await getGroupOrder(code);
  } catch {
    notFound();
  }
  const dishes = await listCityDishesForGroup(group.city);
  const store = await cookies();
  const auth = await getUserBySessionToken(store.get(SESSION_COOKIE)?.value).catch(() => null);
  const isHost = Boolean(auth && auth.user.id === group.host_user_id);

  return <GroupOrderView initialGroup={group} initialDishes={dishes} isHost={isHost} />;
}
