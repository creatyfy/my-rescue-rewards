import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import meuResgateLogo from "@/assets/logo-horizontal.png";
import type { AdminEstablishment, AdminReceiptSummary } from "@/integrations/supabase/admin";
import type { UserSearchResult } from "@/hooks/useAdminReports";

const brl = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

type LoadedImage = { dataUrl: string; width: number; height: number; format: "PNG" | "JPEG" };

// Carrega uma imagem (bundle local ou URL remota) como dataURL + dimensões.
// Usa fetch -> blob -> dataURL para evitar problemas de "canvas tainted" (CORS).
async function loadImage(url: string): Promise<LoadedImage | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = reject;
      img.src = dataUrl;
    });
    const format: "PNG" | "JPEG" = blob.type.includes("png") ? "PNG" : "JPEG";
    return { dataUrl, width: dims.width, height: dims.height, format };
  } catch {
    return null;
  }
}

type GenerateParams = {
  establishment: AdminEstablishment;
  // Comprovantes já filtrados pela loja e pelo período selecionado.
  receipts: AdminReceiptSummary[];
  userLookup: Map<string, UserSearchResult>;
  periodLabel: string;
};

/**
 * Gera e baixa o Relatório de Vendas por Loja em PDF.
 * Considera apenas comprovantes APROVADOS (venda confirmada).
 * Cabeçalho com o logo do Meu Resgate e o logo do parceiro.
 */
export async function generateSalesReportPdf({
  establishment,
  receipts,
  userLookup,
  periodLabel,
}: GenerateParams) {
  const approved = receipts
    .filter((r) => r.status === "approved")
    .sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );

  const totalValue = approved.reduce((sum, r) => sum + Number(r.purchase_value), 0);

  // Agrupa por dia
  const byDay = new Map<string, { count: number; value: number }>();
  approved.forEach((r) => {
    const day = format(new Date(r.created_at), "dd/MM/yyyy");
    const current = byDay.get(day) ?? { count: 0, value: 0 };
    byDay.set(day, {
      count: current.count + 1,
      value: current.value + Number(r.purchase_value),
    });
  });
  const dailyRows = Array.from(byDay.entries()).map(([day, d]) => [
    day,
    String(d.count),
    brl(d.value),
  ]);

  const detailRows = approved.map((r) => [
    format(new Date(r.created_at), "dd/MM/yyyy HH:mm", { locale: ptBR }),
    userLookup.get(r.user_id)?.full_name ?? "Cliente",
    brl(Number(r.purchase_value)),
  ]);

  // Carrega os dois logos (falha graciosa se algum não carregar)
  const [brandLogo, partnerLogo] = await Promise.all([
    loadImage(meuResgateLogo),
    establishment.logo_url ? loadImage(establishment.logo_url) : Promise.resolve(null),
  ]);

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const marginX = 40;

  // Cabeçalho com logos
  const logoTop = 34;
  if (brandLogo) {
    const h = 22;
    const w = (brandLogo.width / brandLogo.height) * h;
    doc.addImage(brandLogo.dataUrl, brandLogo.format, marginX, logoTop, w, h);
  } else {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.text("Meu Resgate", marginX, logoTop + 16);
  }
  if (partnerLogo) {
    const h = 30;
    const w = (partnerLogo.width / partnerLogo.height) * h;
    doc.addImage(partnerLogo.dataUrl, partnerLogo.format, pageW - marginX - w, logoTop - 4, w, h);
  }

  // Linha divisória do cabeçalho
  let y = logoTop + 40;
  doc.setDrawColor(225);
  doc.line(marginX, y, pageW - marginX, y);
  y += 24;

  // Título
  doc.setTextColor(0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("Relatório de Vendas", marginX, y);
  y += 20;
  doc.setFontSize(12);
  doc.text(establishment.name, marginX, y);
  y += 16;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(`Período: ${periodLabel}`, marginX, y);
  doc.text(
    `Emitido em ${format(new Date(), "dd/MM/yyyy HH:mm", { locale: ptBR })}`,
    pageW - marginX,
    y,
    { align: "right" },
  );
  doc.setTextColor(0);
  y += 20;

  // Destaques: valor bruto + nº de vendas
  doc.setFillColor(245, 245, 247);
  doc.roundedRect(marginX, y, pageW - marginX * 2, 48, 6, 6, "F");
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text("Valor bruto no período", marginX + 16, y + 18);
  doc.text("Vendas confirmadas", pageW / 2 + 16, y + 18);
  doc.setTextColor(0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(brl(totalValue), marginX + 16, y + 38);
  doc.text(String(approved.length), pageW / 2 + 16, y + 38);
  y += 66;

  // Quebra por dia
  autoTable(doc, {
    startY: y,
    head: [["Dia", "Vendas", "Valor bruto do dia"]],
    body: dailyRows.length ? dailyRows : [["Sem vendas no período", "0", brl(0)]],
    headStyles: { fillColor: [14, 176, 224], textColor: 255, halign: "left" },
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" } },
    styles: { fontSize: 9, cellPadding: 5 },
    margin: { left: marginX, right: marginX },
    foot: [["Total do período", String(approved.length), brl(totalValue)]],
    footStyles: { fillColor: [235, 235, 238], textColor: 0, fontStyle: "bold", halign: "left" },
  });

  // Detalhamento
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const afterDaily = ((doc as any).lastAutoTable?.finalY ?? y) + 24;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text("Detalhamento das compras", marginX, afterDaily);
  autoTable(doc, {
    startY: afterDaily + 8,
    head: [["Data e hora do envio", "Cliente", "Valor da compra"]],
    body: detailRows.length ? detailRows : [["—", "Sem vendas no período", brl(0)]],
    headStyles: { fillColor: [14, 176, 224], textColor: 255, halign: "left" },
    columnStyles: { 2: { halign: "right" } },
    styles: { fontSize: 9, cellPadding: 5 },
    margin: { left: marginX, right: marginX },
  });

  const safeName =
    establishment.name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\w]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "loja";
  const stamp = format(new Date(), "yyyy-MM-dd");
  doc.save(`relatorio-vendas-${safeName}-${stamp}.pdf`);
}
