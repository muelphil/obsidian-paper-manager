/**
 * Source registry. The order matters twice:
 * - extraction: earlier sources claim their part of the text first (an arXiv DOI is an arXiv
 *   reference, not a generic DOI);
 * - title search: sources are asked in this order until a good match is found.
 */
import type { PaperSource } from "../types";
import { aclSource } from "./acl";
import { arxivSource } from "./arxiv";
import { biorxivSource } from "./biorxiv";
import { cvfSource } from "./cvf";
import { dblpSource } from "./dblp";
import { doiSource } from "./doi";
import { europePmcSource } from "./europepmc";
import { halSource } from "./hal";
import { neuripsSource } from "./neurips";
import { openReviewSource } from "./openreview";
import { pmlrSource } from "./pmlr";
import { semanticScholarSource } from "./semantic-scholar";
import { ssrnSource } from "./ssrn";
import { webPageSource } from "./web-page";
import { zenodoSource } from "./zenodo";

export const SOURCES: PaperSource[] = [
	arxivSource,
	aclSource,
	openReviewSource,
	// Archives whose links or DOIs must be claimed before the generic DOI source.
	biorxivSource,
	europePmcSource,
	pmlrSource,
	neuripsSource,
	cvfSource,
	dblpSource,
	halSource,
	ssrnSource,
	zenodoSource,
	doiSource,
	semanticScholarSource,
	// Last: only links on known publisher hosts that nothing above claimed.
	webPageSource,
];

export function sourceById(id: string): PaperSource | undefined {
	return SOURCES.find((s) => s.id === id);
}
