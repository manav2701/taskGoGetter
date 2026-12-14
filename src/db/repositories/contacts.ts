import type { SqlExecutor } from '../pool.js';
import { COMPANIES, type ContactRecord } from '../../types/domain.js';

interface ContactRow {
  id: number | string;
  name: string;
  email: string | null;
  phone: string | null;
  role_title: string | null;
  companies: unknown;
  slack_user_id: string | null;
  notes: string | null;
  active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

function normalizeCompanies(val: unknown): string[] {
  const arr = Array.isArray(val)
    ? val
    : typeof val === 'string'
      ? (() => {
          try {
            const p = JSON.parse(val);
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })()
      : [];
  return arr.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function mapContactRow(r: ContactRow): ContactRecord {
  return {
    id: Number(r.id),
    name: r.name,
    email: r.email,
    phone: r.phone,
    roleTitle: r.role_title,
    companies: normalizeCompanies(r.companies),
    slackUserId: r.slack_user_id,
    notes: r.notes,
    active: r.active,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  };
}

export function normalizeCompanyName(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('fcb') || s.includes('academy') || s.includes('fcpathway')) {
    return 'FCB Academy UAE';
  }
  if (s.includes('esquire') || s.includes('esqyre')) return 'Esquire';
  if (s.includes('fracture') || s.includes('fractur')) return 'Fracture';
  const exact = COMPANIES.find((c) => c.toLowerCase() === s);
  return exact ?? raw!.trim();
}

export async function listContacts(
  db: SqlExecutor,
  companyFilter?: string,
): Promise<ContactRecord[]> {
  const res = await db.query<ContactRow>(
    `SELECT id, name, email, phone, role_title, companies, slack_user_id, notes, active, created_at, updated_at
     FROM contacts
     WHERE active = TRUE
     ORDER BY name ASC`,
  );
  const all = res.rows.map(mapContactRow);
  if (!companyFilter) return all;
  const norm = companyFilter.trim().toLowerCase();
  return all.filter((c) => c.companies.some((co) => co.toLowerCase() === norm));
}

export async function upsertContact(
  db: SqlExecutor,
  input: {
    id?: number;
    name: string;
    email?: string | null;
    phone?: string | null;
    roleTitle?: string | null;
    companies: string[];
    slackUserId?: string | null;
    notes?: string | null;
  },
): Promise<ContactRecord> {
  const cleanCompanies = Array.from(
    new Set(
      input.companies
        .map((c) => normalizeCompanyName(c))
        .filter((c): c is string => Boolean(c)),
    ),
  );

  if (input.id) {
    const res = await db.query<ContactRow>(
      `UPDATE contacts
       SET name = $2, email = $3, phone = $4, role_title = $5,
           companies = $6::jsonb, slack_user_id = $7, notes = $8, updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, email, phone, role_title, companies, slack_user_id, notes, active, created_at, updated_at`,
      [
        input.id,
        input.name.trim(),
        input.email?.trim() || null,
        input.phone?.trim() || null,
        input.roleTitle?.trim() || null,
        JSON.stringify(cleanCompanies),
        input.slackUserId?.trim() || null,
        input.notes?.trim() || null,
      ],
    );
    if (res.rows[0]) return mapContactRow(res.rows[0]);
  }

  // If email matches an existing active contact, update & merge companies
  const cleanEmail = input.email?.trim().toLowerCase() || null;
  if (cleanEmail) {
    const existing = await db.query<ContactRow>(
      `SELECT id, name, email, phone, role_title, companies, slack_user_id, notes, active, created_at, updated_at
       FROM contacts WHERE LOWER(email) = $1 AND active = TRUE LIMIT 1`,
      [cleanEmail],
    );
    if (existing.rows[0]) {
      const merged = Array.from(
        new Set([...normalizeCompanies(existing.rows[0].companies), ...cleanCompanies]),
      );
      const updated = await db.query<ContactRow>(
        `UPDATE contacts
         SET name = COALESCE(NULLIF($2, ''), name),
             phone = COALESCE($3, phone),
             role_title = COALESCE($4, role_title),
             companies = $5::jsonb,
             slack_user_id = COALESCE($6, slack_user_id),
             notes = COALESCE($7, notes),
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, name, email, phone, role_title, companies, slack_user_id, notes, active, created_at, updated_at`,
        [
          existing.rows[0].id,
          input.name.trim(),
          input.phone?.trim() || null,
          input.roleTitle?.trim() || null,
          JSON.stringify(merged),
          input.slackUserId?.trim() || null,
          input.notes?.trim() || null,
        ],
      );
      return mapContactRow(updated.rows[0]!);
    }
  }

  const inserted = await db.query<ContactRow>(
    `INSERT INTO contacts (name, email, phone, role_title, companies, slack_user_id, notes)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     RETURNING id, name, email, phone, role_title, companies, slack_user_id, notes, active, created_at, updated_at`,
    [
      input.name.trim(),
      input.email?.trim() || null,
      input.phone?.trim() || null,
      input.roleTitle?.trim() || null,
      JSON.stringify(cleanCompanies),
      input.slackUserId?.trim() || null,
      input.notes?.trim() || null,
    ],
  );
  return mapContactRow(inserted.rows[0]!);
}

export async function deleteContact(db: SqlExecutor, id: number): Promise<void> {
  await db.query(`UPDATE contacts SET active = FALSE, updated_at = NOW() WHERE id = $1`, [id]);
}

/**
 * Parses lines of "Name, Email, Role, Companies (semicolon/pipe separated), Phone"
 * or simple "Name | Email | Company" text blocks into contacts.
 */
export async function bulkImportContacts(
  db: SqlExecutor,
  rawText: string,
  defaultCompany?: string | null,
): Promise<number> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let count = 0;

  for (const line of lines) {
    if (/^name[\s,|;\t]+email/i.test(line)) continue; // skip header row
    const parts = line.includes('|')
      ? line.split('|').map((s) => s.trim())
      : line.includes('\t')
        ? line.split('\t').map((s) => s.trim())
        : line.split(',').map((s) => s.trim());

    const name = parts[0];
    if (!name) continue;

    let email: string | null = null;
    let phone: string | null = null;
    let roleTitle: string | null = null;
    const companies: string[] = [];

    for (const part of parts.slice(1)) {
      if (!part) continue;
      if (part.includes('@') && !part.includes(' ')) {
        email = part;
      } else if (/^\+?[\d\s()-]{7,}$/.test(part)) {
        phone = part;
      } else {
        const tokens = part.split(/[;/&]+/).map((t) => t.trim()).filter(Boolean);
        let matchedAnyCompany = false;
        for (const t of tokens) {
          const norm = normalizeCompanyName(t);
          if (norm && COMPANIES.includes(norm as (typeof COMPANIES)[number])) {
            companies.push(norm);
            matchedAnyCompany = true;
          }
        }
        if (!matchedAnyCompany && !roleTitle) {
          roleTitle = part;
        }
      }
    }

    if (companies.length === 0 && defaultCompany) {
      const norm = normalizeCompanyName(defaultCompany);
      if (norm) companies.push(norm);
    }

    await upsertContact(db, {
      name,
      email,
      phone,
      roleTitle,
      companies,
    });
    count += 1;
  }

  return count;
}
