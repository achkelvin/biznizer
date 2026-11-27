import type { CatalogProduct } from "@/lib/catalog/types";

export const demoProducts: CatalogProduct[] = [
  { id: "amber-50", name: "Amber No. 50", category: "Signature", price: 349000, cost: 120000, stock: 12, sku: "AMB-050" },
  { id: "cedar-04", name: "Cedar No. 04", category: "Woody", price: 289000, cost: 95000, stock: 8, sku: "CED-004" },
  { id: "fig-12", name: "Fig No. 12", category: "Fresh", price: 319000, cost: 110000, stock: 6, sku: "FIG-012" },
  { id: "linen-08", name: "Linen No. 08", category: "Everyday", price: 249000, cost: 80000, stock: 0, sku: "LIN-008" },
];
