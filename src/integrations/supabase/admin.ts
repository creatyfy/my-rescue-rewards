import { supabase } from "./client";
import { getPublicUrl, uploadEstablishmentImage, uploadProductImage } from "./storage";

export type ReceiptReviewStatus = "pending" | "approved" | "rejected";

export type AdminReceipt = {
  id: string;
  purchase_value: number;
  points: number;
  status: ReceiptReviewStatus;
  receipt_image_url: string | null;
  created_at: string;
  user_id: string;
  user_name: string | null;
  store_name: string | null;
};

export type AdminReceiptUser = {
  user_id: string;
  full_name: string | null;
  cpf: string | null;
  document: string | null;
  email: string | null;
  phone: string | null;
  created_at: string | null;
  role: string | null;
};

export type AdminReceiptDetails = AdminReceipt & {
  establishment_id: string | null;
  user: AdminReceiptUser | null;
};

export type ReceiptAuditEntry = {
  id: string;
  receipt_id: string;
  changed_at: string;
  admin_id: string | null;
  admin_name: string | null;
  field: string;
  old_value: string | null;
  new_value: string | null;
};

export type ReceiptUpdateInput = {
  establishment_id?: string | null;
  purchase_value?: number;
  points_earned?: number;
  status?: ReceiptReviewStatus;
};

export type ReceiptFieldChange = {
  field: string;
  oldValue: string | null;
  newValue: string | null;
};

export type AdminEstablishment = {
  id: string;
  name: string;
  description: string | null;
  address: string | null;
  qr_code_token: string;
  logo_url: string | null;
  active: boolean;
  created_at: string;
};

// REMOVIDO: AdminStore e AdminQrCode - tabelas não existem no schema atual
// O sistema usa "establishments" para lojas parceiras

export type AdminProduct = {
  id: string;
  name: string;
  description: string | null;
  image_url: string | null;
  points_cost: number;
  prize_value_reais: number | null;
  points_calculated: number | null;
  points_manual_edit: boolean;
  price_reais: number | null;
  stock: number;
  active: boolean;
  created_at: string;
};

export type AdminRedemption = {
  id: string;
  status: RedemptionStatus;
  points_spent: number;
  created_at: string;
  user_id: string;
  product_name: string | null;
  delivery_cep: string | null;
  delivery_address: string | null;
  delivery_number: string | null;
  delivery_neighborhood: string | null;
  delivery_city: string | null;
  delivery_state: string | null;
};

export type AdminReceiptSummary = {
  id: string;
  status: ReceiptReviewStatus;
  purchase_value: number;
  points: number;
  created_at: string;
  establishment_id: string | null;
  establishment_name: string | null;
  user_id: string;
  image_path: string | null;
};

const normalizeReceiptStatus = (status?: string | null): ReceiptReviewStatus => {
  if (status === "approved" || status === "rejected") {
    return status;
  }
  if (status === "em_analise") {
    return "pending";
  }
  return "pending";
};

export type RedemptionStatus = "em_analise" | "concluido" | "cancelado";

const normalizeRedemptionStatus = (status?: string | null): RedemptionStatus => {
  if (status === "concluido" || status === "cancelado" || status === "em_analise") {
    return status;
  }
  if (status === "completed") {
    return "concluido";
  }
  if (status === "cancelled") {
    return "cancelado";
  }
  return "em_analise";
};

export const resolveAdminAccess = async (): Promise<boolean> => {
  try {
    const { data: userData, error: userError } = await supabase.auth.getUser();

    if (userError || !userData.user) {
      return false;
    }

    const { data, error } = await supabase
      .from("user_roles")
      .select("user_id")
      .eq("user_id", userData.user.id)
      .eq("role", "admin")
      .maybeSingle();

    if (error) {
      console.warn("admin access could not be resolved:", error.message);
      return false;
    }

    return Boolean(data);
  } catch {
    return false;
  }
};

// REMOVIDO: bootstrapFirstAdmin - auto-promoção desabilitada por segurança
// A promoção de admin só pode ser feita por outro admin via promote_user_to_admin

export type AppUserRole = "admin" | "motoboy" | "user";

// Resolve o papel do usuário logado (admin, motoboy ou user comum).
// Usa claim_motoboy_access, que também reconcilia: se o e-mail estiver na lista
// de motoboys autorizados e a conta ainda for comum, libera o acesso na hora.
export const resolveUserRole = async (): Promise<AppUserRole> => {
  try {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return "user";

    const { data, error } = await supabase.rpc("claim_motoboy_access");
    if (!error && typeof data === "string") {
      if (data === "admin" || data === "motoboy") return data;
      return "user";
    }

    // Fallback: leitura direta do papel
    const { data: roleRow } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id)
      .maybeSingle();
    const role = (roleRow as { role?: string } | null)?.role;
    if (role === "admin" || role === "motoboy") return role;
    return "user";
  } catch {
    return "user";
  }
};

export type AdminUser = {
  user_id: string;
  email: string;
  full_name: string | null;
  role: string;
  created_at: string;
  blocked?: boolean;
};

export const fetchAdminUsers = async (): Promise<AdminUser[]> => {
  try {
    // v2 traz também o campo "blocked" (usuário bloqueado). Se não existir
    // (deploy antigo), cai de volta na versão sem o campo.
    const { data, error } = await supabase.rpc("list_users_for_admin_v2" as never);

    if (error) {
      console.warn("list_users_for_admin_v2 failed, falling back:", error.message);
      const fallback = await supabase.rpc("list_users_for_admin");
      if (fallback.error) {
        console.warn("list_users_for_admin failed:", fallback.error.message);
        return [];
      }
      return (fallback.data ?? []) as AdminUser[];
    }

    return (data ?? []) as unknown as AdminUser[];
  } catch {
    return [];
  }
};

// Bloqueia ou desbloqueia um usuário. Ao bloquear: a pessoa não consegue mais
// logar, nem criar pedidos/comprovantes, e os pedidos pendentes dela são
// cancelados. Feito via RPC SECURITY DEFINER (admin_set_user_blocked),
// restrita a administradores. Retorna o novo estado (true = bloqueado).
export const setUserBlocked = async (
  targetUserId: string,
  blocked: boolean,
): Promise<boolean> => {
  const { data, error } = await supabase.rpc("admin_set_user_blocked" as never, {
    p_target_user_id: targetUserId,
    p_blocked: blocked,
  } as never);

  if (error) {
    throw error;
  }

  return Boolean(data);
};

export const promoteUserToAdmin = async (targetUserId: string): Promise<boolean> => {
  const { data, error } = await supabase.rpc("promote_user_to_admin", {
    p_target_user_id: targetUserId,
  });

  if (error) {
    throw error;
  }

  return Boolean(data);
};

export const demoteAdminToUser = async (targetUserId: string): Promise<boolean> => {
  const { data, error } = await supabase.rpc("demote_admin_to_user", {
    p_target_user_id: targetUserId,
  });

  if (error) {
    throw error;
  }

  return Boolean(data);
};

export const adminDeleteUser = async (targetUserId: string): Promise<boolean> => {
  const { data, error } = await supabase.functions.invoke("admin-delete-user", {
    body: { target_user_id: targetUserId },
  });

  if (error) {
    throw error;
  }

  if (!data?.success) {
    throw new Error(data?.error ?? "Não foi possível excluir a conta.");
  }

  return true;
};

export const fetchPendingReceipts = async (): Promise<AdminReceipt[]> => {
  const result = await fetchAdminReceipts({ status: "pending" });
  return result.items;
};

export const fetchAdminReceipts = async (params?: {
  status?: ReceiptReviewStatus;
  query?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: AdminReceipt[]; total: number; page: number; pageSize: number }> => {
  const status = params?.status;
  const query = (params?.query ?? "").trim();
  const pageSize = Math.max(1, Math.min(params?.pageSize ?? 20, 50));
  const page = Math.max(1, params?.page ?? 1);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  try {
    let q = supabase
      .from("receipts")
      .select(
        "id, purchase_value, points_earned, status, image_path, created_at, user_id, establishments(name)",
        { count: "exact" },
      )
      .order("created_at", { ascending: false });

    if (status) {
      q = q.eq("status", status);
    }

    if (query) {
      q = q.or(`establishments.name.ilike.%${query}%`);
    }

    const { data, error, count } = await q.range(from, to);

    if (error) {
      console.warn("receipts query failed:", error.message);
      return { items: [], total: 0, page, pageSize };
    }

    const userIds = Array.from(new Set((data ?? []).map((receipt) => receipt.user_id).filter(Boolean)));
    const profileMap = new Map<string, AdminProfile>();

    if (userIds.length > 0) {
      const profilesData = await fetchAdminProfiles();
      profilesData
        .filter((profile) => userIds.includes(profile.user_id))
        .forEach((profile) => {
          profileMap.set(profile.user_id, profile);
        });
    }

    const items = (data ?? []).map((receipt) => ({
      id: receipt.id,
      purchase_value: receipt.purchase_value,
      points: receipt.points_earned,
      status: normalizeReceiptStatus(receipt.status),
      receipt_image_url: receipt.image_path,
      created_at: receipt.created_at,
      user_id: receipt.user_id,
      user_name: profileMap.get(receipt.user_id)?.full_name ?? null,
      store_name: receipt.establishments?.name ?? null,
    })) as AdminReceipt[];

    return {
      items,
      total: Number(count ?? 0),
      page,
      pageSize,
    };
  } catch {
    return { items: [], total: 0, page, pageSize };
  }
};

export const fetchAdminReceiptDetails = async (receiptId: string): Promise<AdminReceiptDetails | null> => {
  try {
    const { data, error } = await supabase
      .from("receipts")
      .select("id, purchase_value, points_earned, status, image_path, created_at, user_id, establishment_id, establishments(name)")
      .eq("id", receiptId)
      .maybeSingle();

    if (error || !data) {
      console.warn("receipt details not available:", error?.message ?? "not found");
      return null;
    }

    const [users, profiles] = await Promise.all([fetchAdminUsers(), fetchAdminProfiles()]);
    const matchedUser = users.find((user) => user.user_id === data.user_id) ?? null;
    const matchedProfile = profiles.find((profile) => profile.user_id === data.user_id) ?? null;

    const user: AdminReceiptUser | null =
      matchedUser || matchedProfile
        ? {
            user_id: data.user_id,
            full_name: matchedProfile?.full_name ?? matchedUser?.full_name ?? null,
            cpf: matchedProfile?.cpf ?? null,
            document: null,
            email: matchedUser?.email ?? null,
            phone: matchedProfile?.phone ?? null,
            created_at: matchedUser?.created_at ?? matchedProfile?.created_at ?? null,
            role: matchedUser?.role ?? null,
          }
        : null;

    return {
      id: data.id,
      purchase_value: data.purchase_value,
      points: data.points_earned,
      status: normalizeReceiptStatus(data.status),
      receipt_image_url: data.image_path ?? null,
      created_at: data.created_at,
      user_id: data.user_id,
      user_name: matchedProfile?.full_name ?? matchedUser?.full_name ?? null,
      store_name: data.establishments?.name ?? null,
      establishment_id: data.establishment_id ?? null,
      user,
    };
  } catch (error) {
    console.warn("receipt details fetch failed:", error);
    return null;
  }
};

export const fetchAdminUserDetails = async (userId: string): Promise<AdminReceiptUser | null> => {
  try {
    const [users, profiles] = await Promise.all([fetchAdminUsers(), fetchAdminProfiles()]);
    const matchedUser = users.find((user) => user.user_id === userId) ?? null;
    const matchedProfile = profiles.find((profile) => profile.user_id === userId) ?? null;

    if (!matchedUser && !matchedProfile) {
      return null;
    }

    return {
      user_id: userId,
      full_name: matchedProfile?.full_name ?? matchedUser?.full_name ?? null,
      cpf: matchedProfile?.cpf ?? null,
      document: null,
      email: matchedUser?.email ?? null,
      phone: matchedProfile?.phone ?? null,
      created_at: matchedUser?.created_at ?? matchedProfile?.created_at ?? null,
      role: matchedUser?.role ?? null,
    };
  } catch (error) {
    console.warn("admin user details fetch failed:", error);
    return null;
  }
};

const recordReceiptAuditEntries = async (
  receiptId: string,
  changes: ReceiptFieldChange[],
  adminId: string | null,
) => {
  if (changes.length === 0) {
    return;
  }

  const changedAt = new Date().toISOString();
  try {
    const { error } = await (supabase as any)
      .from("receipt_audit_logs")
      .insert(
        changes.map((change) => ({
          receipt_id: receiptId,
          changed_at: changedAt,
          admin_id: adminId,
          field: change.field,
          old_value: change.oldValue,
          new_value: change.newValue,
        })),
      );

    if (error) {
      throw error;
    }
  } catch (error) {
    console.warn("receipt audit insert failed, using admin log fallback:", error);
    try {
      await supabase.rpc("log_admin_action", {
        p_action: "receipt_update",
        p_target_table: "receipts",
        p_target_id: receiptId,
        p_details: {
          changes,
          changed_at: changedAt,
          admin_id: adminId,
        },
      });
    } catch (fallbackError) {
      console.warn("log_admin_action fallback failed:", fallbackError);
    }
  }
};

export const updateAdminReceipt = async (
  receiptId: string,
  updates: ReceiptUpdateInput,
  changes: ReceiptFieldChange[],
) => {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) {
    throw userError;
  }

  // Only update columns that exist in the database schema
  const dbUpdates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (updates.establishment_id !== undefined) {
    dbUpdates.establishment_id = updates.establishment_id;
  }
  if (updates.purchase_value !== undefined) {
    dbUpdates.purchase_value = updates.purchase_value;
  }
  if (updates.points_earned !== undefined) {
    dbUpdates.points_earned = updates.points_earned;
  }
  if (updates.status !== undefined) {
    dbUpdates.status = updates.status;
  }

  const { error } = await supabase
    .from("receipts")
    .update(dbUpdates)
    .eq("id", receiptId);

  if (error) {
    throw error;
  }

  await recordReceiptAuditEntries(receiptId, changes, userData.user?.id ?? null);

  return true;
};

const getAuditEntriesFromAdminLogs = async (
  receiptId: string,
  adminMap: Map<string, string | null>,
): Promise<ReceiptAuditEntry[]> => {
  const { data, error } = await supabase
    .from("admin_audit_logs")
    .select("id, created_at, admin_id, details")
    .eq("target_id", receiptId)
    .eq("action", "receipt_update")
    .order("created_at", { ascending: true });

  if (error) {
    console.warn("admin audit log fetch failed:", error.message);
    return [];
  }

  return (data ?? []).flatMap((entry: any) => {
    const details = entry.details as {
      changes?: { field: string; oldValue?: string | null; newValue?: string | null }[];
      changed_at?: string;
    };
    if (!details?.changes || !Array.isArray(details.changes)) {
      return [];
    }
    const changedAt = details.changed_at ?? entry.created_at;
    return details.changes.map((change, index) => ({
      id: `${entry.id}-${index}`,
      receipt_id: receiptId,
      changed_at: changedAt,
      admin_id: entry.admin_id ?? null,
      admin_name: adminMap.get(entry.admin_id) ?? null,
      field: change.field,
      old_value: change.oldValue ?? null,
      new_value: change.newValue ?? null,
    }));
  });
};

export const fetchReceiptAuditHistory = async (receiptId: string): Promise<ReceiptAuditEntry[]> => {
  try {
    const [users, { data, error }] = await Promise.all([
      fetchAdminUsers(),
      (supabase as any)
        .from("receipt_audit_logs")
        .select("id, receipt_id, changed_at, admin_id, field, old_value, new_value")
        .eq("receipt_id", receiptId)
        .order("changed_at", { ascending: true }),
    ]);

    if (error) {
      console.warn("receipt audit log fetch failed:", error.message);
      const adminMap = new Map(users.map((user) => [user.user_id, user.full_name ?? user.email]));
      return await getAuditEntriesFromAdminLogs(receiptId, adminMap);
    }

    const adminMap = new Map(users.map((user) => [user.user_id, user.full_name ?? user.email]));
    const auditEntries = (data ?? []).map((entry: any) => ({
      id: entry.id,
      receipt_id: entry.receipt_id,
      changed_at: entry.changed_at,
      admin_id: entry.admin_id ?? null,
      admin_name: adminMap.get(entry.admin_id) ?? null,
      field: entry.field,
      old_value: entry.old_value ?? null,
      new_value: entry.new_value ?? null,
    }));
    if (auditEntries.length > 0) {
      return auditEntries;
    }
    return await getAuditEntriesFromAdminLogs(receiptId, adminMap);
  } catch (error) {
    console.warn("receipt audit log fetch failed:", error);
    return [];
  }
};

export const reviewReceipt = async (receiptId: string, status: ReceiptReviewStatus) => {
  console.info("Tentativa de revisão de comprovante:", { receiptId, status });
  const { data: userData, error: userError } = await supabase.auth.getUser();

  if (userError) {
    throw userError;
  }

  if (!userData.user) {
    throw new Error("Usuário não autenticado.");
  }

  const reviewTimestamp = new Date().toISOString();
  const reviewedAt = reviewTimestamp;
  const reviewedBy = userData.user.id;
  const { error } = await supabase
    .from("receipts")
    .update({
      status,
      reviewed_at: reviewedAt,
      reviewed_by: reviewedBy,
    })
    .eq("id", receiptId);

  if (error) {
    console.error("Erro ao atualizar comprovante:", {
      receiptId,
      status,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    const message = error.message.toLowerCase();
    if (message.includes("permission") || message.includes("not authorized") || message.includes("forbidden")) {
      console.warn("Erro de permissão ao revisar comprovante:", {
        receiptId,
        status,
        message: error.message,
      });
    }
    throw error;
  }

  return true;
};

export const fetchAdminReceiptsSummary = async (): Promise<AdminReceiptSummary[]> => {
  try {
    const { data, error } = await supabase
      .from("receipts")
      .select(
        "id, status, purchase_value, points_earned, created_at, establishment_id, establishments(name), user_id, image_path",
      )
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("receipts table not available:", error.message);
      return [];
    }

    return (data ?? []).map((receipt) => ({
      id: receipt.id,
      status: normalizeReceiptStatus(receipt.status),
      purchase_value: receipt.purchase_value,
      points: receipt.points_earned,
      created_at: receipt.created_at,
      establishment_id: receipt.establishment_id ?? null,
      establishment_name: receipt.establishments?.name ?? null,
      user_id: receipt.user_id,
      image_path: receipt.image_path ?? null,
    })) as AdminReceiptSummary[];
  } catch {
    return [];
  }
};

export const fetchAdminRedemptions = async (): Promise<AdminRedemption[]> => {
  try {
    const { data, error } = await supabase
      .from("redemptions")
      .select(`
        id, status, points_spent, created_at, user_id,
        delivery_cep, delivery_address, delivery_number,
        delivery_neighborhood, delivery_city, delivery_state,
        products(name)
      `)
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("redemptions table not available:", error.message);
      return [];
    }

    return (data ?? []).map((redemption) => ({
      id: redemption.id,
      status: normalizeRedemptionStatus(redemption.status),
      points_spent: redemption.points_spent,
      created_at: redemption.created_at,
      user_id: redemption.user_id,
      product_name: redemption.products?.name ?? null,
      delivery_cep: redemption.delivery_cep ?? null,
      delivery_address: redemption.delivery_address ?? null,
      delivery_number: redemption.delivery_number ?? null,
      delivery_neighborhood: redemption.delivery_neighborhood ?? null,
      delivery_city: redemption.delivery_city ?? null,
      delivery_state: redemption.delivery_state ?? null,
    })) as AdminRedemption[];
  } catch {
    return [];
  }
};

export type AdminProfile = {
  user_id: string;
  full_name: string | null;
  cpf: string | null;
  phone: string | null;
  created_at: string | null;
};

export const fetchAdminProfiles = async (): Promise<AdminProfile[]> => {
  try {
    // Use secure RPC function to bypass RLS and fetch profiles as admin
    const { data, error } = await supabase.rpc("list_profiles_for_admin");

    if (error) {
      console.warn("list_profiles_for_admin failed:", error.message);
      return [];
    }

    return (data ?? []).map((profile: { user_id: string; full_name: string | null; cpf: string | null; phone: string | null; created_at: string | null }) => ({
      user_id: profile.user_id,
      full_name: profile.full_name,
      cpf: profile.cpf,
      phone: profile.phone,
      created_at: profile.created_at,
    })) as AdminProfile[];
  } catch {
    return [];
  }
};

export const updateAdminRedemptionStatus = async (
  redemptionId: string,
  status: RedemptionStatus,
) => {
  const { error } = await supabase.rpc("update_redemption_status_admin", {
    p_redemption_id: redemptionId,
    p_new_status: status,
  });

  if (error) {
    throw new Error(error.message);
  }

  return true;
};

export const fetchAdminProducts = async (): Promise<AdminProduct[]> => {
  try {
    const { data, error } = await supabase
      .from("products")
      .select("id, name, description, image_url, points_cost, prize_value_reais, points_calculated, points_manual_edit, price_reais, stock, active, created_at")
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("products table not available:", error.message);
      return [];
    }

    return (data ?? []).map((product) => ({
      ...product,
      points_manual_edit: product.points_manual_edit ?? false,
    })) as AdminProduct[];
  } catch {
    return [];
  }
};

export const fetchAdminEstablishments = async (): Promise<AdminEstablishment[]> => {
  try {
    const { data, error } = await supabase
      .from("establishments")
      .select("id, name, description, address, qr_code_token, logo_url, active, created_at")
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("establishments table not available:", error.message);
      return [];
    }

    return (data ?? []) as AdminEstablishment[];
  } catch {
    return [];
  }
};

// REMOVIDO: funções de stores e qr_codes - tabelas não existem no schema
// O sistema usa "establishments" para lojas parceiras com qr_code_token

export const createEstablishment = async (input: {
  name: string;
  description?: string | null;
  address?: string | null;
  qrCodeToken: string;
  logoFile?: File | null;
  logoUrl?: string | null;
  active: boolean;
}) => {
  const logoUrl = input.logoFile
    ? getPublicUrl("establishments", await uploadEstablishmentImage(input.logoFile))
    : input.logoUrl ?? null;

  const { data, error } = await supabase
    .from("establishments")
    .insert({
      name: input.name,
      description: input.description ?? null,
      address: input.address ?? null,
      qr_code_token: input.qrCodeToken,
      logo_url: logoUrl,
      active: input.active,
    })
    .select("id, name, description, address, qr_code_token, logo_url, active, created_at")
    .single();

  if (error) {
    throw error;
  }

  return data as AdminEstablishment;
};

export const updateEstablishment = async (input: {
  id: string;
  name: string;
  description?: string | null;
  address?: string | null;
  qrCodeToken: string;
  logoFile?: File | null;
  logoUrl?: string | null;
  active: boolean;
}) => {
  const logoUrl = input.logoFile
    ? getPublicUrl("establishments", await uploadEstablishmentImage(input.logoFile))
    : input.logoUrl ?? null;

  const { data, error } = await supabase
    .from("establishments")
    .update({
      name: input.name,
      description: input.description ?? null,
      address: input.address ?? null,
      qr_code_token: input.qrCodeToken,
      logo_url: logoUrl,
      active: input.active,
    })
    .eq("id", input.id)
    .select("id, name, description, address, qr_code_token, logo_url, active, created_at")
    .single();

  if (error) {
    throw error;
  }

  return data as AdminEstablishment;
};

export const deleteEstablishment = async (id: string): Promise<{ archived: boolean }> => {
  const { error } = await supabase.from("establishments").delete().eq("id", id);

  if (!error) {
    return { archived: false };
  }

  // 23503 = violação de chave estrangeira: a loja tem comprovantes vinculados.
  // Não dá pra apagar sem perder o histórico, então apenas desativamos
  // (mesmo padrão usado nos produtos).
  if (error.code === "23503") {
    const { error: archiveError } = await supabase
      .from("establishments")
      .update({ active: false })
      .eq("id", id);

    if (archiveError) {
      throw archiveError;
    }

    return { archived: true };
  }

  throw error;
};

// Ativa/desativa a loja (desativada = não gera cupons, não aceita comprovantes,
// some para os usuários). Reversível.
export const setEstablishmentActive = async (id: string, active: boolean) => {
  const { error } = await supabase
    .from("establishments")
    .update({ active })
    .eq("id", id);

  if (error) {
    throw error;
  }

  return true;
};

// Exclusão TOTAL a critério do admin: apaga a loja + comprovantes + pontos
// gerados por eles (cascata feita na função segura admin_delete_establishment).
export const adminDeleteEstablishmentFull = async (id: string) => {
  const { error } = await supabase.rpc("admin_delete_establishment", { p_id: id });

  if (error) {
    throw error;
  }

  return true;
};

export const createProduct = async (input: {
  name: string;
  description?: string | null;
  pointsCost: number;
  prizeValueReais?: number | null;
  pointsCalculated?: number | null;
  pointsManualEdit?: boolean;
  priceReais?: number | null;
  stock: number;
  imageFile?: File | null;
  imageUrl?: string | null;
  active: boolean;
}) => {
  const imageUrl = input.imageFile
    ? getPublicUrl("products", await uploadProductImage(input.imageFile))
    : input.imageUrl ?? null;

  const { data, error } = await supabase
    .from("products")
    .insert({
      name: input.name,
      description: input.description ?? null,
      points_cost: input.pointsCost,
      prize_value_reais: input.prizeValueReais ?? null,
      points_calculated: input.pointsCalculated ?? null,
      points_manual_edit: input.pointsManualEdit ?? false,
      price_reais: input.priceReais ?? null,
      stock: input.stock,
      image_url: imageUrl,
      active: input.active,
    })
    .select("id, name, description, image_url, points_cost, prize_value_reais, points_calculated, points_manual_edit, price_reais, stock, active, created_at")
    .single();

  if (error) {
    throw error;
  }

  return {
    ...data,
    points_manual_edit: data.points_manual_edit ?? false,
  } as AdminProduct;
};

export const updateProduct = async (input: {
  id: string;
  name: string;
  description?: string | null;
  pointsCost: number;
  prizeValueReais?: number | null;
  pointsCalculated?: number | null;
  pointsManualEdit?: boolean;
  priceReais?: number | null;
  stock: number;
  imageFile?: File | null;
  imageUrl?: string | null;
  active: boolean;
}) => {
  const imageUrl = input.imageFile
    ? getPublicUrl("products", await uploadProductImage(input.imageFile))
    : input.imageUrl ?? null;

  const { data, error } = await supabase
    .from("products")
    .update({
      name: input.name,
      description: input.description ?? null,
      points_cost: input.pointsCost,
      prize_value_reais: input.prizeValueReais ?? null,
      points_calculated: input.pointsCalculated ?? null,
      points_manual_edit: input.pointsManualEdit ?? false,
      price_reais: input.priceReais ?? null,
      stock: input.stock,
      image_url: imageUrl,
      active: input.active,
    })
    .eq("id", input.id)
    .select("id, name, description, image_url, points_cost, prize_value_reais, points_calculated, points_manual_edit, price_reais, stock, active, created_at")
    .single();

  if (error) {
    throw error;
  }

  return {
    ...data,
    points_manual_edit: data.points_manual_edit ?? false,
  } as AdminProduct;
};

export const deleteProduct = async (id: string) => {
  const { error } = await supabase.from("products").delete().eq("id", id);

  if (!error) {
    return { archived: false };
  }

  if (error.code === "23503") {
    const { error: archiveError } = await supabase
      .from("products")
      .update({ active: false, stock: 0 })
      .eq("id", id);

    if (archiveError) {
      throw archiveError;
    }

    return { archived: true };
  }

  throw error;
};

// ---------------------------------------------------------------------------
// Pedidos (compras com dinheiro / pagamento híbrido) — Fase 2
// ---------------------------------------------------------------------------

export type AdminOrderStatus =
  | "pending_payment"
  | "paid"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "expired";

export type AdminOrder = {
  id: string;
  user_id: string;
  product_name: string | null;
  price_reais: number;
  points_applied: number;
  discount_reais: number;
  delivery_fee_reais: number;
  amount_reais: number;
  status: AdminOrderStatus;
  payment_provider: string | null;
  payment_id: string | null;
  motoboy_id: string | null;
  created_at: string;
  paid_at: string | null;
  delivery_cep: string | null;
  delivery_address: string | null;
  delivery_number: string | null;
  delivery_neighborhood: string | null;
  delivery_city: string | null;
  delivery_state: string | null;
};

export const fetchAdminOrders = async (): Promise<AdminOrder[]> => {
  try {
    const { data, error } = await (supabase as any)
      .from("orders")
      .select(
        `id, user_id, product_name, price_reais, points_applied, discount_reais,
         delivery_fee_reais, amount_reais, status, payment_provider, payment_id, motoboy_id,
         created_at, paid_at, delivery_cep, delivery_address, delivery_number,
         delivery_neighborhood, delivery_city, delivery_state`,
      )
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("orders table not available:", error.message);
      return [];
    }

    return ((data ?? []) as Record<string, unknown>[]).map((o) => ({
      id: o.id as string,
      user_id: o.user_id as string,
      product_name: (o.product_name as string) ?? null,
      price_reais: Number(o.price_reais ?? 0),
      points_applied: Number(o.points_applied ?? 0),
      discount_reais: Number(o.discount_reais ?? 0),
      delivery_fee_reais: Number(o.delivery_fee_reais ?? 0),
      amount_reais: Number(o.amount_reais ?? 0),
      status: o.status as AdminOrderStatus,
      payment_provider: (o.payment_provider as string) ?? null,
      payment_id: (o.payment_id as string) ?? null,
      motoboy_id: (o.motoboy_id as string) ?? null,
      created_at: o.created_at as string,
      paid_at: (o.paid_at as string) ?? null,
      delivery_cep: (o.delivery_cep as string) ?? null,
      delivery_address: (o.delivery_address as string) ?? null,
      delivery_number: (o.delivery_number as string) ?? null,
      delivery_neighborhood: (o.delivery_neighborhood as string) ?? null,
      delivery_city: (o.delivery_city as string) ?? null,
      delivery_state: (o.delivery_state as string) ?? null,
    })) as AdminOrder[];
  } catch {
    return [];
  }
};

// Confirma o pagamento de um pedido: debita os pontos aplicados (se houver),
// baixa o estoque, marca como pago e notifica o cliente. Feito via RPC
// SECURITY DEFINER (confirm_order_payment), restrito a admin.
export const confirmOrderPayment = async (orderId: string) => {
  const { error } = await supabase.rpc("confirm_order_payment" as never, {
    p_order_id: orderId,
  } as never);

  if (error) {
    throw new Error(error.message);
  }

  return true;
};

// Marca um pedido pago como enviado / saiu para entrega. Via RPC SECURITY
// DEFINER (mark_order_shipped) — também notifica o cliente (push automático).
export const markOrderShipped = async (orderId: string) => {
  const { error } = await supabase.rpc("mark_order_shipped" as never, {
    p_order_id: orderId,
  } as never);

  if (error) {
    throw new Error(error.message);
  }

  return true;
};

// Marca um pedido já pago como entregue. Via RPC SECURITY DEFINER
// (mark_order_delivered) para também notificar o cliente (push automático
// pelo gatilho existente na tabela notifications).
export const markOrderDelivered = async (orderId: string) => {
  const { error } = await supabase.rpc("mark_order_delivered" as never, {
    p_order_id: orderId,
  } as never);

  if (error) {
    throw new Error(error.message);
  }

  return true;
};

// Cancela um pedido. Só deve ser usado em pedidos ainda não pagos — não
// estorna pontos nem estoque (nada foi debitado antes do pagamento).
export const cancelAdminOrder = async (orderId: string) => {
  const { error } = await (supabase as any)
    .from("orders")
    .update({ status: "cancelled" })
    .eq("id", orderId);

  if (error) {
    throw new Error(error.message);
  }

  return true;
};

// ---------------------------------------------------------------------------
// Contadores de pendências para os badges do menu admin
// ---------------------------------------------------------------------------

export type AdminPendingCounts = {
  receipts: number; // comprovantes aguardando análise
  redemptions: number; // resgates em análise
  orders: number; // pedidos aguardando pagamento
};

export const fetchAdminPendingCounts = async (): Promise<AdminPendingCounts> => {
  const counts: AdminPendingCounts = { receipts: 0, redemptions: 0, orders: 0 };

  const [receiptsRes, redemptionsRes, ordersRes] = await Promise.all([
    supabase
      .from("receipts")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase
      .from("redemptions")
      .select("id", { count: "exact", head: true })
      .eq("status", "em_analise"),
    (supabase as any)
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending_payment"),
  ]);

  if (!receiptsRes.error) counts.receipts = receiptsRes.count ?? 0;
  if (!redemptionsRes.error) counts.redemptions = redemptionsRes.count ?? 0;
  if (!ordersRes.error) counts.orders = ordersRes.count ?? 0;

  return counts;
};

// ---------------------------------------------------------------------------
// Motoboys (entregas)
// ---------------------------------------------------------------------------

export type Motoboy = {
  user_id: string;
  full_name: string | null;
  email: string | null;
};

// Admin: torna um usuário motoboy (ou remove o papel, voltando a 'user').
export const setMotoboyRole = async (userId: string, enable: boolean) => {
  const { error } = await supabase.rpc("set_motoboy_role", {
    p_target_user_id: userId,
    p_enable: enable,
  });
  if (error) throw new Error(error.message);
  return true;
};

// Admin: lista os motoboys cadastrados.
export const fetchMotoboys = async (): Promise<Motoboy[]> => {
  const { data, error } = await supabase.rpc("list_users_for_admin");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ user_id: string; email: string | null; full_name: string | null; role: string }>)
    .filter((u) => u.role === "motoboy")
    .map((u) => ({ user_id: u.user_id, full_name: u.full_name, email: u.email }));
};

// Admin: atribui uma entrega (pedido pago) a um motoboy -> marca como enviado.
export const assignOrderMotoboy = async (orderId: string, motoboyId: string) => {
  const { error } = await supabase.rpc("assign_order_motoboy" as never, {
    p_order_id: orderId,
    p_motoboy_id: motoboyId,
  } as never);
  if (error) throw new Error(error.message);
  return true;
};

// ---- Lado do motoboy ----

export type MotoboyDelivery = {
  id: string;
  product_name: string | null;
  amount_reais: number;
  status: AdminOrderStatus;
  created_at: string;
  customer_name: string | null;
  customer_phone: string | null;
  delivery_cep: string | null;
  delivery_address: string | null;
  delivery_number: string | null;
  delivery_neighborhood: string | null;
  delivery_city: string | null;
  delivery_state: string | null;
};

export const fetchMotoboyDeliveries = async (): Promise<MotoboyDelivery[]> => {
  const { data, error } = await supabase.rpc("list_motoboy_deliveries");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map((d) => ({
    id: d.id as string,
    product_name: (d.product_name as string) ?? null,
    amount_reais: Number(d.amount_reais ?? 0),
    status: d.status as AdminOrderStatus,
    created_at: d.created_at as string,
    customer_name: (d.customer_name as string) ?? null,
    customer_phone: (d.customer_phone as string) ?? null,
    delivery_cep: (d.delivery_cep as string) ?? null,
    delivery_address: (d.delivery_address as string) ?? null,
    delivery_number: (d.delivery_number as string) ?? null,
    delivery_neighborhood: (d.delivery_neighborhood as string) ?? null,
    delivery_city: (d.delivery_city as string) ?? null,
    delivery_state: (d.delivery_state as string) ?? null,
  }));
};

// Motoboy: conclui a entrega digitando o código que o cliente recebeu.
export const completeOrderDelivery = async (orderId: string, token: string) => {
  const { error } = await supabase.rpc("complete_order_delivery" as never, {
    p_order_id: orderId,
    p_token: token,
  } as never);
  if (error) throw new Error(error.message);
  return true;
};

// ---- Convites de motoboy (pré-cadastro por e-mail) ----

export type MotoboyInvite = {
  email: string;
  created_at: string;
  claimed_at: string | null;
  user_id: string | null;
  full_name: string | null;
  is_active: boolean;
};

// Admin pré-cadastra o e-mail de um motoboy. Se a conta já existir, promove na
// hora ("promoted"); senão fica aguardando o cadastro ("invited").
export const inviteMotoboy = async (email: string): Promise<"invited" | "promoted"> => {
  const { data, error } = await supabase.rpc("invite_motoboy", { p_email: email });
  if (error) throw new Error(error.message);

  // Envia o e-mail de convite para o entregador (não bloqueia a autorização).
  try {
    await supabase.functions.invoke("notify-motoboy-invite", {
      body: { email: email.trim().toLowerCase() },
    });
  } catch (e) {
    console.warn("Falha ao enviar e-mail de convite do motoboy:", e);
  }

  return (data as "invited" | "promoted") ?? "invited";
};

export const fetchMotoboyInvites = async (): Promise<MotoboyInvite[]> => {
  const { data, error } = await supabase.rpc("list_motoboy_invites");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    email: r.email as string,
    created_at: r.created_at as string,
    claimed_at: (r.claimed_at as string) ?? null,
    user_id: (r.user_id as string) ?? null,
    full_name: (r.full_name as string) ?? null,
    is_active: Boolean(r.is_active),
  }));
};

// Remove o convite. Se o motoboy já estava ativo, rebaixa para usuário comum.
export const removeMotoboyInvite = async (
  email: string,
  userId: string | null,
  isActive: boolean,
) => {
  if (userId && isActive) {
    await setMotoboyRole(userId, false).catch(() => undefined);
  }
  const { error } = await supabase
    .from("motoboy_invites")
    .delete()
    .eq("email", email.toLowerCase());
  if (error) throw new Error(error.message);
  return true;
};
