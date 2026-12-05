/** CVF Open Access (CVPR, ICCV, WACV, …): openaccess.thecvf.com pages and PDFs; metadata from citation_* tags. */
import { metaPageSource } from "./html-meta";

export const cvfSource = metaPageSource({
	id: "cvf",
	name: "CVF Open Access",
	// .../content/CVPR2023/html/Name_CVPR_2023_paper.html, .../content/CVPR2023/papers/Name_CVPR_2023_paper.pdf,
	// older: .../content_cvpr_2017/html/…; workshops: .../content/CVPR2023W/ABC/html/…
	patterns: [
		/https?:\/\/openaccess\.thecvf\.com\/(content[\w]*(?:\/[\w-]+?)*?)\/(?:html|papers)\/(?:[\w-]+\/)?([\w-]+?_paper)\.(?:html|pdf)/gi,
	],
	toId: (m) => `${m[1]}/${m[2]}`,
	pageUrl: (id) => {
		const i = id.lastIndexOf("/");
		return `https://openaccess.thecvf.com/${id.slice(0, i)}/html/${id.slice(i + 1)}.html`;
	},
});
