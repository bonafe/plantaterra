import { plantaTerraDB } from "../db/plantaterra_db.js";
import { exportarProjeto, importarArquivo } from "../db/exportador_projeto.js";
import { abrirDialogoServidor } from "./dialogo_servidor.js";
import { exportarGeoJSON, exportarKML, exportarKMZ, exportarKMLTrilha } from "../db/exportador_geoespacial.js";
import { CaptadorTrilha } from "../gps/captador_trilha.js";
import {
    recalcularNivelamento,
    corrigirAlturasDigitadasEmCm,
    nomePadraoDaEstacao,
    consolidarPontosDoProjeto,
    leiturasDestoantes,
    definirZero
} from "../dominio/nivelamento.js";
import { gerarCurvasDeNivel } from "../geo/curvas_de_nivel.js";
import { simplificarTrilha, avaliarFechamento } from "../geo/douglas_peucker.js";
import { calcularCascoConvexo } from "../geo/casco_convexo.js";
import { areaPoligonoMetros2 } from "../geo/geodesia.js";
import { dividirEmMetros } from "../geo/segmentador_linha.js";
import { calcularMatrizSaf } from "../geo/matriz_saf.js";
import { agruparPlantasPorMetro, aplicarDadosNaPlanta, resumirLinhas, descreverResumoLinhas } from "../dominio/saf.js";
import { buscarCatalogo } from "../db/catalogo_nacional.js";
import { obterRegistros } from "../db/biblioteca.js";
import { especieDoRegistro } from "../dominio/biblioteca_unificada.js";
import { analisarArquivoParaImportacao, importarParaProjeto } from "../kml/importador_saf.js";
import { escaparHtml, formatarArea, formatarData, formatarCentimetros } from "./util_dom.js";
import "./mapa_projeto.js";
import "./captura_gps.js";
import "./matriz_saf.js";
import "./andar_gps.js";
import "./dialogo_planta_metro.js";
import "./resumo_metro.js";
import "./editor_pontos_trilha.js";
import "./dialogo_estacao.js";
import "./dialogo_leitura.js";
import "./lista_estacoes.js";
import "./dialogo_historico_perimetro.js";
import "./dialogo_importar_saf.js";

const CHAVE_ULTIMO_LUGAR = "plantaterra:ultimo-lugar";

// Mesma condição do css/estilo.css: aqui o detalhe do metro cabe ao lado da matriz.
const TELA_LARGA = "(min-width: 900px) and (min-height: 560px)";

/**
 * <painel-projeto data-id="...">: tela principal de um projeto — mapa +
 * fluxos de mapeamento de perímetro e de registro de nível.
 */
export class PainelProjeto extends HTMLElement {

    async connectedCallback() {
        this.projetoId = this.dataset.id;
        this.projeto = await plantaTerraDB.obterProjeto(this.projetoId);

        if (!this.projeto) {
            this.innerHTML = `<p>Projeto não encontrado. <a href="#/">Voltar</a></p>`;
            return;
        }

        this.innerHTML = `
            <div class="tela-painel-projeto">
                <header class="cabecalho-app cabecalho-projeto">
                    <a href="#/" class="botao-voltar" aria-label="Voltar">←</a>
                    <nav class="migalhas" aria-label="Você está em"></nav>
                    <button type="button" data-acao="abrir-menu" class="botao-icone" aria-label="Menu do projeto" aria-haspopup="true" aria-expanded="false">⋮</button>
                    <nav class="menu-projeto" hidden>
                        <p class="menu-projeto-titulo">Exportar</p>
                        <button type="button" data-acao="exportar-backup">
                            <strong>Backup do projeto</strong><span>.json — para restaurar depois</span>
                        </button>
                        <button type="button" data-acao="exportar-geojson">
                            <strong>GeoJSON</strong><span>.geojson — QGIS, Mapbox etc.</span>
                        </button>
                        <button type="button" data-acao="exportar-kml">
                            <strong>KML</strong><span>.kml — Google Earth</span>
                        </button>
                        <button type="button" data-acao="exportar-kmz">
                            <strong>KMZ completo</strong><span>.kmz — Google Earth</span>
                        </button>
                        <p class="menu-projeto-titulo">Enviar</p>
                        <button type="button" data-acao="enviar-servidor">
                            <strong>Para um servidor</strong><span>opcional — só este projeto, depois de você conferir</span>
                        </button>
                        <p class="menu-projeto-titulo">Importar</p>
                        <button type="button" data-acao="importar-backup">
                            <strong>Backup</strong><span>.json — cria um projeto novo (não sobrescreve)</span>
                        </button>
                        <button type="button" data-acao="importar-kmz">
                            <strong>KMZ/KML</strong><span>SAF, linhas de plantio e contexto, neste projeto</span>
                        </button>
                        <input type="file" accept="application/json,.json" data-acao="importar-backup-arquivo" hidden />
                    </nav>
                </header>

                <div class="mapa-caixa">
                    <mapa-projeto class="mapa"></mapa-projeto>
                    <resumo-metro hidden></resumo-metro>
                    <button type="button" class="mapa-ampliar" data-acao="mapa-ampliar" aria-label="Ampliar mapa" hidden>⤢</button>
                </div>

                <div class="painel-inferior">
                    <div class="vista-entrada">
                        <button type="button" class="cartao-entrada" data-vista="perimetro">
                            <strong>Perímetro</strong>
                            <span class="resumo-perimetro"></span>
                        </button>
                        <button type="button" class="cartao-entrada" data-vista="estacoes">
                            <strong>Estações de nível</strong>
                            <span class="resumo-estacoes"></span>
                        </button>
                        <button type="button" class="cartao-entrada" data-vista="saf">
                            <strong>Sistemas Agroflorestais (SAF)</strong>
                            <span class="resumo-saf"></span>
                        </button>
                    </div>

                    <div class="secoes-padrao" hidden>
                        <section class="secao-perimetro" data-vista-secao="perimetro">
                            <div class="secao-cabecalho">
                                <h2>Perímetro</h2>
                                <span class="area-perimetro"></span>
                            </div>
                            <label class="campo-checkbox">
                                <input type="checkbox" name="terreno_convexo" />
                                Meu terreno é convexo (sem reentrâncias)
                            </label>
                            <p class="ajuda-campo">
                                Marque se o terreno não tem "cantos para dentro" (ex: um retângulo). O perímetro passa a
                                ser fechado pelos pontos mais externos que você caminhou, mesmo que tenha desviado de
                                plantas ou obstáculos em alguns trechos da divisa.
                            </p>
                            <button type="button" data-acao="mapear-perimetro" class="botao-secundario botao-largo">
                                Mapear perímetro caminhando
                            </button>
                            <button type="button" data-acao="abrir-historico-perimetro" class="botao-secundario botao-largo">
                                Histórico de rodadas
                            </button>
                        </section>

                        <section class="secao-estacoes" data-vista-secao="estacoes">
                            <div class="secao-cabecalho">
                                <h2>Estações de nível</h2>
                                <button type="button" data-acao="nova-estacao" class="botao-primario">+ Estação</button>
                            </div>
                            <lista-estacoes></lista-estacoes>
                        </section>

                        <section class="secao-curvas" data-vista-secao="estacoes">
                            <button type="button" data-acao="gerar-curvas" class="botao-secundario botao-largo">
                                Gerar curvas de nível
                            </button>
                        </section>
                    </div>

                    <section class="vista-saf" hidden>
                        <input type="file" accept=".kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz" data-acao="importar-arquivo-saf" hidden />
                        <div class="saf-modos" role="tablist">
                            <button type="button" class="saf-modo saf-modo-ativo" data-modo="atual">Atual</button>
                            <button type="button" class="saf-modo" data-modo="andar">📍 Andar</button>
                        </div>
                        <div class="saf-seletor"></div>

                        <andar-gps></andar-gps>

                        <p class="editor-saf-info"></p>
                        <matriz-saf></matriz-saf>
                    </section>
                </div>

                <editor-pontos-trilha></editor-pontos-trilha>

                <captura-gps></captura-gps>
                <dialog class="dialogo-caminhada">
                    <h2>Mapeando perímetro</h2>
                    <p class="caminhada-status">Pontos capturados: 0</p>
                    <div class="acoes-formulario">
                        <button type="button" data-acao="pausar-caminhada">Pausar</button>
                        <button type="button" data-acao="desfazer-ponto-caminhada">Desfazer último ponto</button>
                        <button type="button" data-acao="concluir-caminhada" class="botao-primario">Concluir</button>
                        <button type="button" data-acao="cancelar-caminhada">Cancelar</button>
                    </div>
                </dialog>

                <dialogo-historico-perimetro></dialogo-historico-perimetro>

                <dialogo-estacao></dialogo-estacao>
                <dialogo-leitura></dialogo-leitura>

                <dialogo-importar-saf></dialogo-importar-saf>

                <dialogo-planta-metro></dialogo-planta-metro>
            </div>
        `;

        this.mapaElemento = this.querySelector("mapa-projeto");
        this.capturaGps = this.querySelector("captura-gps");

        this._wireMenu();
        this._wireTerrenoConvexo();
        this._wirePerimetro();
        this._wireEditorPontosTrilha();
        this._wireEstacoes();
        this._wireCurvasDeNivel();
        this._wireSaf();
        this._wireVistaSaf();
        this._wireNavegacao();
        this._renderizarMigalhas();

        // A propriedade inteira já na abertura: usa o retângulo gravado, sem esperar as camadas carregarem.
        if (this.projeto.extensao_propriedade) this.mapaElemento.enquadrarExtensao(this.projeto.extensao_propriedade);

        await this.recarregarTudo();

        // Reabre no lugar onde a pessoa estava (ex: dentro da agrofloresta).
        const lugar = this._lugarLembrado();
        if (lugar && ["perimetro", "estacoes", "saf"].includes(lugar.vista)) {
            await this._irParaVista(lugar.vista);
        }
    }

    async recarregarTudo() {
        const [trilhaAtiva, trilhas, estacoesComLeituras, safsComLinhas, elementosContexto] = await Promise.all([
            plantaTerraDB.trilhaAtiva(this.projetoId),
            plantaTerraDB.listarTrilhas(this.projetoId),
            plantaTerraDB.listarTodasLeiturasDoProjeto(this.projetoId),
            plantaTerraDB.listarTodasLinhasDoProjeto(this.projetoId),
            plantaTerraDB.listarElementosContexto(this.projetoId)
        ]);

        this.trilhaAtiva = trilhaAtiva;
        // As altitudes são derivadas das medidas: refeitas aqui, a tela nunca depende de um valor gravado pela metade.
        this.estacoesComLeituras = recalcularNivelamento(estacoesComLeituras);
        this.safsComLinhas = safsComLinhas;

        // Vários perímetros podem estar marcados como visíveis ao mesmo tempo
        // (ex: a propriedade toda + uma área interna) — o campo "ativo" segue
        // existindo só para o resumo de área do topo e a exportação completa.
        const trilhasVisiveis = trilhas.filter(t => t.visivel !== false);

        this.mapaElemento.definirElementosContexto(elementosContexto);
        this.mapaElemento.definirPerimetros(trilhasVisiveis);
        this.mapaElemento.definirEstacoesELeituras(this.estacoesComLeituras);
        this.mapaElemento.definirLinhasSaf(safsComLinhas);
        // Mede a propriedade com tudo desenhado (lê o mapa já), antes de filtrar pela estação escolhida.
        const extensaoGravada = this._atualizarExtensaoPropriedade();
        if (this._estacaoNoMapa) this._desenharNiveisNoMapa();
        // Na vista SAF o mapa acompanha a fileira/a pessoa: não reenquadra tudo a cada recarga.
        if (this._vista !== "saf") this._enquadrarVista();
        await extensaoGravada;

        const areaElemento = this.querySelector(".area-perimetro");
        areaElemento.textContent = trilhaAtiva?.poligono?.length >= 3
            ? formatarArea(areaPoligonoMetros2(trilhaAtiva.poligono))
            : "ainda não mapeado";

        this._renderizarListaEstacoes();
        this._atualizarResumos();
        if (this._vista === "saf") await this._recarregarVistaSaf();
    }

    /** As estações cujos pontos valem no mapa e nas curvas: todas, ou só a escolhida. */
    _estacoesNoMapa() {
        return this.estacoesComLeituras.filter(({ estacao }) => !this._estacaoNoMapa || estacao.id === this._estacaoNoMapa);
    }

    _desenharNiveisNoMapa() {
        this.mapaElemento.definirEstacoesELeituras(this.estacoesComLeituras, { somenteEstacaoId: this._estacaoNoMapa });
    }

    /** Escolhe a estação mostrada sozinha no mapa (null = todas). */
    _mostrarSoEstacao(estacaoId) {
        if (estacaoId === (this._estacaoNoMapa ?? null)) return;
        this._estacaoNoMapa = estacaoId;
        const lista = this.querySelector("lista-estacoes");
        lista.marcarEstacao(estacaoId);
        const nome = estacaoId && this._itemDaEstacao(estacaoId).estacao.nome;
        this.querySelector('[data-acao="gerar-curvas"]').textContent =
            nome ? `Gerar curvas de nível — só ${nome}` : "Gerar curvas de nível";
        // Curvas já desenhadas eram de outro conjunto de pontos.
        this.mapaElemento.definirIsolinhas([]);
        this._desenharNiveisNoMapa();
    }

    /** Nas estações de nível o mapa fecha nos pontos medidos; nas demais telas, na propriedade. */
    _enquadrarVista() {
        // O mapa pode ter acabado de mudar de tamanho por CSS (ex: saindo da agrofloresta).
        this.mapaElemento.invalidarTamanho();
        if (this._vista === "estacoes" && this.mapaElemento.ajustarZoomParaLeituras()) return;
        this.mapaElemento.ajustarZoomParaConteudo();
    }

    /**
     * Mantém em projeto.extensao_propriedade o retângulo que cobre os pontos mais distantes
     * (perímetro, estações, SAF, contexto): é o que enquadra a propriedade inteira ao abrir o projeto.
     * Só grava quando muda (docs/especificacao.md §8).
     */
    async _atualizarExtensaoPropriedade() {
        const nova = this.mapaElemento.extensaoDoConteudo();
        if (!nova) return;
        const antiga = this.projeto.extensao_propriedade;
        const igual = antiga && ["sul", "oeste", "norte", "leste"].every(k => Math.abs(antiga[k] - nova[k]) < 1e-7);
        if (igual) return;
        this.projeto = await plantaTerraDB.salvar("projeto", { ...this.projeto, extensao_propriedade: nova });
    }

    // ---------------- Migalhas (breadcrumbs) ----------------

    static NOMES_VISTA = { perimetro: "Perímetro", estacoes: "Estações de nível", saf: "Agrofloresta" };

    /**
     * Cabeçalho "← Projeto / Agrofloresta / SAF / Linha X · metro N": mostra onde a pessoa está e
     * cada trecho (menos o último) leva de volta àquele nível.
     */
    _renderizarMigalhas() {
        const nav = this.querySelector(".migalhas");
        if (!nav) return;
        const trechos = [{ texto: this.projeto.nome, nivel: "projeto" }];
        if (this._vista !== "entrada") {
            trechos.push({ texto: PainelProjeto.NOMES_VISTA[this._vista], nivel: "vista" });
            if (this._vista === "saf") {
                const safAtual = this._dadosSaf?.find(d => d.saf.id === this._safAtualId)?.saf;
                if (safAtual) trechos.push({ texto: safAtual.nome, nivel: "saf" });
                if (this._rotuloMetroAberto && this.querySelector("dialogo-planta-metro")?.aberto) {
                    trechos.push({ texto: this._rotuloMetroAberto, nivel: "metro" });
                }
            }
        }
        nav.innerHTML = trechos.map((t, i) => i === trechos.length - 1
            ? `<span class="migalha migalha-atual" aria-current="page">${escaparHtml(t.texto)}</span>`
            : `<button type="button" class="migalha" data-nivel="${t.nivel}">${escaparHtml(t.texto)}</button><span class="migalha-separador" aria-hidden="true">/</span>`
        ).join("");
    }

    // ---------------- Exportar ----------------

    /**
     * Menu "⋮" do cabeçalho: exportar (backup e formatos GIS) e importar (backup
     * .json, que cria um projeto novo, e KMZ/KML, que entra neste projeto).
     */
    _wireMenu() {
        const botao = this.querySelector('[data-acao="abrir-menu"]');
        const menu = this.querySelector(".menu-projeto");
        const arquivoBackup = menu.querySelector('[data-acao="importar-backup-arquivo"]');

        const fechar = () => {
            menu.hidden = true;
            botao.setAttribute("aria-expanded", "false");
            document.removeEventListener("pointerdown", foraDoMenu, true);
            document.removeEventListener("keydown", aoTeclar, true);
        };
        const foraDoMenu = evento => {
            if (!menu.contains(evento.target) && !botao.contains(evento.target)) fechar();
        };
        const aoTeclar = evento => {
            if (evento.key === "Escape") fechar();
        };
        const abrir = () => {
            menu.hidden = false;
            botao.setAttribute("aria-expanded", "true");
            document.addEventListener("pointerdown", foraDoMenu, true);
            document.addEventListener("keydown", aoTeclar, true);
        };
        this._fecharMenu = fechar;

        botao.addEventListener("click", () => (menu.hidden ? abrir() : fechar()));

        const acoes = {
            "exportar-backup": () => exportarProjeto(this.projetoId),
            "enviar-servidor": async () => {
                const projeto = await plantaTerraDB.obterProjeto(this.projetoId);
                if (projeto) abrirDialogoServidor({ projetoId: projeto.id, nomeProjeto: projeto.nome });
            },
            "exportar-geojson": () => exportarGeoJSON(this.projetoId),
            "exportar-kml": () => exportarKML(this.projetoId),
            "exportar-kmz": () => exportarKMZ(this.projetoId),
            "importar-backup": () => arquivoBackup.click(),
            // Mesmo fluxo do botão "Importar KMZ/KML" da vista SAF (pré-visualização antes de gravar).
            "importar-kmz": () => this.querySelector('[data-acao="importar-arquivo-saf"]').click()
        };
        menu.addEventListener("click", evento => {
            const item = evento.target.closest("button[data-acao]");
            if (!item || !acoes[item.dataset.acao]) return;
            fechar();
            acoes[item.dataset.acao]();
        });

        arquivoBackup.addEventListener("change", async evento => {
            const arquivo = evento.target.files[0];
            evento.target.value = "";
            if (!arquivo) return;
            try {
                const { projetos, biblioteca } = await importarArquivo(arquivo);
                const partes = [];
                if (projetos.length) partes.push(`${projetos.length} projeto(s) novo(s)`);
                if (biblioteca) {
                    partes.push(`biblioteca: ${biblioteca.adicionadas} espécie(s) adicionada(s)` +
                        (biblioteca.jaExistentes ? `, ${biblioteca.jaExistentes} já existia(m)` : ""));
                }
                const resumo = `Importação concluída: ${partes.join(" · ")}.`;
                // Um projeto só (sem biblioteca): oferece abrir; o atual não foi tocado.
                if (projetos.length === 1 && !biblioteca) {
                    if (confirm(`${resumo}\n\nAbrir o projeto importado agora?`)) location.hash = `#/projeto/${projetos[0].id}`;
                } else {
                    alert(`${resumo} Veja na lista de projetos.`);
                }
            } catch (erro) {
                alert(`Não foi possível importar o arquivo: ${erro.message}`);
            }
        });
    }

    // ---------------- Terreno convexo ----------------

    /**
     * Convexidade é uma característica do terreno, não de uma rodada de
     * captura específica — por isso é uma configuração do projeto (não do
     * editor de pontos), e alterá-la recalcula na hora o polígono de todas
     * as rodadas já salvas (ver docs/especificacao.md secao 6).
     */
    _wireTerrenoConvexo() {
        const checkbox = this.querySelector('[name="terreno_convexo"]');
        checkbox.checked = !!this.projeto.terreno_convexo;

        checkbox.addEventListener("change", async () => {
            const convexo = checkbox.checked;
            this.projeto = await plantaTerraDB.salvar("projeto", {
                ...this.projeto,
                terreno_convexo: convexo,
                atualizado_em: Date.now()
            });

            const trilhas = await plantaTerraDB.listarTrilhas(this.projetoId);
            await Promise.all(trilhas.map(trilha => {
                const poligono = convexo
                    ? calcularCascoConvexo(trilha.pontos_brutos)
                    : simplificarTrilha(trilha.pontos_brutos);
                if (poligono.length < 3) return null;
                return plantaTerraDB.salvarTrilha({ ...trilha, poligono });
            }));

            await this.recarregarTudo();
        });
    }

    // ---------------- Perímetro ----------------

    _wirePerimetro() {
        const dialogo = this.querySelector(".dialogo-caminhada");
        const status = this.querySelector(".caminhada-status");

        this.querySelector('[data-acao="mapear-perimetro"]').addEventListener("click", () => {
            this.captadorTrilha = new CaptadorTrilha();
            this.mapaElemento.iniciarTrilhaEmProgresso();

            this.captadorTrilha.addEventListener(CaptadorTrilha.EVENTO_PONTO_ADICIONADO, evento => {
                status.textContent = `Pontos capturados: ${evento.detail.totalPontos}`;
                this.mapaElemento.atualizarTrilhaEmProgresso(this.captadorTrilha.pontosBrutos);
            });

            this.captadorTrilha.addEventListener(CaptadorTrilha.EVENTO_POSICAO_ATUAL, evento => {
                this.mapaElemento.atualizarPosicaoAtual(evento.detail.lat, evento.detail.lon);
            });

            this.captadorTrilha.iniciar();
            status.textContent = "Pontos capturados: 0";
            dialogo.showModal();
        });

        this.querySelector('[data-acao="pausar-caminhada"]').addEventListener("click", evento => {
            if (this.captadorTrilha.pausado) {
                this.captadorTrilha.retomar();
                evento.target.textContent = "Pausar";
            } else {
                this.captadorTrilha.pausar();
                evento.target.textContent = "Retomar";
            }
        });

        this.querySelector('[data-acao="desfazer-ponto-caminhada"]').addEventListener("click", () => {
            this.captadorTrilha.removerUltimoPonto();
            status.textContent = `Pontos capturados: ${this.captadorTrilha.pontosBrutos.length}`;
            this.mapaElemento.atualizarTrilhaEmProgresso(this.captadorTrilha.pontosBrutos);
        });

        this.querySelector('[data-acao="cancelar-caminhada"]').addEventListener("click", () => {
            this.captadorTrilha.parar();
            this.mapaElemento.pararTrilhaEmProgresso();
            dialogo.close();
        });

        this.querySelector('[data-acao="concluir-caminhada"]').addEventListener("click", async () => {
            const resultado = this.captadorTrilha.concluir();
            this.mapaElemento.pararTrilhaEmProgresso();
            dialogo.close();

            const poligono = this.projeto.terreno_convexo
                ? calcularCascoConvexo(resultado.pontos_brutos)
                : resultado.poligono;

            if (poligono.length < 3) {
                alert("Poucos pontos capturados para formar um perímetro. Tente novamente.");
                return;
            }

            if (!this.projeto.terreno_convexo && !resultado.fechamentoOk) {
                const continuar = confirm(
                    `O ponto final ficou a ${resultado.distanciaFechamento.toFixed(0)} m do ponto inicial — ` +
                    "pode não ter fechado a volta completa da propriedade. Salvar mesmo assim?"
                );
                if (!continuar) return;
            }

            if (this.trilhaAtiva) {
                await plantaTerraDB.salvarTrilha({ ...this.trilhaAtiva, ativo: false });
            }

            await plantaTerraDB.salvarTrilha({
                projeto_id: this.projetoId,
                nome: `Perímetro ${formatarData(Date.now())}`,
                pontos_brutos: resultado.pontos_brutos,
                poligono,
                ativo: true,
                visivel: true,
                criado_em: Date.now()
            });

            await this.recarregarTudo();
        });

        this._wireHistoricoPerimetro();
    }

    /**
     * Histórico de rodadas do perímetro: o <dialogo-historico-perimetro> mostra e
     * avisa; aqui ficam o banco, o editor de pontos, a exportação e a recarga.
     */
    _wireHistoricoPerimetro() {
        const dialogo = this.querySelector("dialogo-historico-perimetro");

        // Cada ação grava, atualiza a lista do diálogo e redesenha o projeto.
        const aplicar = async acaoNoBanco => {
            await acaoNoBanco();
            await this._renderizarHistoricoPerimetro();
            await this.recarregarTudo();
        };

        this.querySelector('[data-acao="abrir-historico-perimetro"]').addEventListener("click", async () => {
            await this._renderizarHistoricoPerimetro();
            dialogo.abrir();
        });

        dialogo.addEventListener("definir-principal", evento =>
            aplicar(() => plantaTerraDB.definirTrilhaAtiva(this.projetoId, evento.detail.id)));

        dialogo.addEventListener("excluir-rodada", evento =>
            aplicar(() => plantaTerraDB.removerTrilha(evento.detail.id)));

        dialogo.addEventListener("renomear-rodada", evento => aplicar(async () => {
            const trilha = await plantaTerraDB.obterTrilha(evento.detail.id);
            await plantaTerraDB.salvarTrilha({ ...trilha, nome: evento.detail.nome });
        }));

        dialogo.addEventListener("visibilidade-alterada", evento => aplicar(async () => {
            const trilha = await plantaTerraDB.obterTrilha(evento.detail.id);
            await plantaTerraDB.salvarTrilha({ ...trilha, visivel: evento.detail.visivel });
        }));

        dialogo.addEventListener("editar-pontos", async evento => {
            const trilha = await plantaTerraDB.obterTrilha(evento.detail.id);
            dialogo.fechar();
            this._abrirEditorPontosTrilha(trilha);
        });

        dialogo.addEventListener("exportar-kml", async evento => {
            const trilha = await plantaTerraDB.obterTrilha(evento.detail.id);
            exportarKMLTrilha(trilha, this.projeto.nome);
        });
    }

    async _renderizarHistoricoPerimetro() {
        this.querySelector("dialogo-historico-perimetro").rodadas = await plantaTerraDB.listarTrilhas(this.projetoId);
    }

    /**
     * Editor de pontos brutos de uma rodada de captura já salva: mostra cada
     * ponto no mapa em gradiente (azul = mais antigo, vermelho = mais
     * recente), permite selecionar um ponto clicando nele e excluí-lo, e só
     * grava no banco (recalculando o polígono) quando o usuário confirma.
     * O estado da edição vive no <editor-pontos-trilha>; aqui ficam o mapa,
     * a validação do polígono e o banco.
     */
    _wireEditorPontosTrilha() {
        const editor = this.querySelector("editor-pontos-trilha");
        this._editorPontos = editor;

        this.mapaElemento.addEventListener("ponto-trilha-clicado", evento => {
            editor.selecionarPonto(evento.detail.indice);
        });

        editor.addEventListener("pontos-mudaram", evento => {
            const { pontos, indiceSelecionado, tMin, tMax, primeira } = evento.detail;
            this.mapaElemento.exibirPontosTrilhaEditavel(pontos, { indiceSelecionado, tMin, tMax, ajustarZoom: primeira });
            if (this.projeto.terreno_convexo) {
                this.mapaElemento.definirPreviaPoligono(calcularCascoConvexo(pontos));
            } else {
                this.mapaElemento.limparPreviaPoligono();
            }
        });

        editor.addEventListener("fechado", () => {
            this.mapaElemento.limparPreviaPoligono();
            this.mapaElemento.limparPontosTrilhaEditavel();
            this.querySelector(".painel-inferior").hidden = false;
            this.mapaElemento.invalidarTamanho();
            this.mapaElemento.ajustarZoomParaConteudo();
        });

        editor.addEventListener("salvar-solicitado", async evento => {
            const { pontos } = evento.detail;

            if (pontos.length < 3) {
                alert("É preciso manter pelo menos 3 pontos para formar um perímetro.");
                return;
            }

            const poligono = this.projeto.terreno_convexo
                ? calcularCascoConvexo(pontos)
                : simplificarTrilha(pontos);

            if (poligono.length < 3) {
                alert("Poucos pontos restantes para formar um perímetro. Não é possível salvar.");
                return;
            }

            if (!this.projeto.terreno_convexo) {
                const { fechamentoOk, distanciaFechamento } = avaliarFechamento(poligono);
                if (!fechamentoOk) {
                    const continuar = confirm(
                        `O ponto final ficou a ${distanciaFechamento.toFixed(0)} m do ponto inicial — ` +
                        "pode não ter fechado a volta completa da propriedade. Salvar mesmo assim?"
                    );
                    if (!continuar) return;
                }
            }

            const trilha = await plantaTerraDB.obterTrilha(this._trilhaEmEdicaoId);
            await plantaTerraDB.salvarTrilha({ ...trilha, pontos_brutos: pontos, poligono });

            editor.fechar();
            await this._renderizarHistoricoPerimetro();
            await this.recarregarTudo();
        });
    }

    _abrirEditorPontosTrilha(trilha) {
        this._trilhaEmEdicaoId = trilha.id;
        // Modo de tela cheia: esconde as demais seções (não fica só visualmente
        // por trás — ficavam clicáveis também) e o mapa cresce para ocupar
        // quase toda a tela, dando espaço de verdade para tocar nos pontos.
        this.querySelector(".painel-inferior").hidden = true;
        this.mapaElemento.invalidarTamanho();
        this._editorPontos.abrir({ pontos: trilha.pontos_brutos ?? [] });
    }

    // ---------------- Estações e leituras ----------------

    /**
     * Estações e leituras: <dialogo-estacao>, <dialogo-leitura> e <lista-estacoes>
     * só mostram e avisam; aqui ficam o GPS (<captura-gps>), o banco e a recarga.
     */
    _wireEstacoes() {
        const dialogoEstacao = this.querySelector("dialogo-estacao");
        const dialogoLeitura = this.querySelector("dialogo-leitura");
        const lista = this.querySelector("lista-estacoes");

        const capturar = () => this.capturaGps.abrir();
        dialogoEstacao.capturador = capturar;
        dialogoLeitura.capturador = capturar;

        this.querySelector('[data-acao="nova-estacao"]').addEventListener("click", () => {
            dialogoEstacao.abrir({
                estacoesParaAmarrar: this.estacoesComLeituras
                    .filter(({ leituras }) => leituras.some(l => l.eh_ponto_amarracao))
                    .map(({ estacao }) => ({ id: estacao.id, nome: estacao.nome }))
            });
        });

        dialogoEstacao.addEventListener("estacao-criada", async evento => {
            // Fecha já: um segundo toque em "Salvar" não cria duas estações.
            dialogoEstacao.fechar();
            await plantaTerraDB.criarEstacao({ projetoId: this.projetoId, ...evento.detail });
            await this.recarregarTudo();
        });

        lista.addEventListener("leitura-destacada", evento => {
            const { leituraId, clicada, estacaoId } = evento.detail;
            // Clicar numa leitura de outra estação passa o mapa para ela.
            if (clicada && leituraId && this._estacaoNoMapa && estacaoId !== this._estacaoNoMapa) {
                this._mostrarSoEstacao(estacaoId);
                this._enquadrarVista();
            }
            this.mapaElemento.destacarLeitura(leituraId);
        });

        lista.addEventListener("estacao-alternada", evento => {
            lista.selecionar(null);
            this.mapaElemento.destacarLeitura(null);
            this._mostrarSoEstacao(evento.detail.estacaoId);
            this._enquadrarVista();
        });

        this.mapaElemento.addEventListener("estacao-clicada", async evento => {
            const { estacaoId } = evento.detail;
            if (this.querySelector(".painel-inferior").hidden || this.estacoesComLeituras.length < 2) return;
            if (this._vista !== "estacoes") await this._irParaVista("estacoes");
            this._mostrarSoEstacao(estacaoId === this._estacaoNoMapa ? null : estacaoId);
            this._enquadrarVista();
        });

        this.mapaElemento.addEventListener("leitura-clicada", async evento => {
            const { leituraId } = evento.detail;
            if (this.querySelector(".painel-inferior").hidden) return;
            if (this._vista !== "estacoes") await this._irParaVista("estacoes");
            lista.selecionar(leituraId);
            // Sem rótulo no realce: o toque no mapa já mostra o balão.
            this.mapaElemento.destacarLeitura(leituraId, { comRotulo: false });
        });

        lista.addEventListener("zero-solicitado", async evento => {
            await this._gravarNivelamento(definirZero(this.estacoesComLeituras, evento.detail.leituraId));
        });

        lista.addEventListener("nova-leitura-solicitada", evento => {
            // O ponto novo precisa aparecer: se o mapa mostrava outra estação, passa para esta.
            if (this._estacaoNoMapa) this._mostrarSoEstacao(evento.detail.estacaoId);
            this._estacaoIdParaLeitura = evento.detail.estacaoId;
            dialogoLeitura.abrir();
        });

        lista.addEventListener("editar-estacao-solicitada", evento => {
            dialogoEstacao.abrir({ estacao: this._itemDaEstacao(evento.detail.estacaoId).estacao });
        });

        lista.addEventListener("editar-leitura-solicitada", evento => {
            const { estacaoId, leituraId } = evento.detail;
            this._estacaoIdParaLeitura = estacaoId;
            dialogoLeitura.abrir({ leitura: this._itemDaEstacao(estacaoId).leituras.find(l => l.id === leituraId) });
        });

        dialogoEstacao.addEventListener("estacao-editada", async evento => {
            const { id, nome, coordenada } = evento.detail;
            const outras = this.estacoesComLeituras.map(item => item.estacao).filter(e => e.id !== id);
            await this._gravarNivelamento(this.estacoesComLeituras.map(item => item.estacao.id !== id ? item : {
                ...item,
                estacao: {
                    ...item.estacao,
                    nome: nome || nomePadraoDaEstacao(outras),
                    coordenada
                }
            }));
            dialogoEstacao.fechar();
        });

        dialogoLeitura.addEventListener("leitura-criada", async evento => {
            const estacaoId = this._estacaoIdParaLeitura;
            if (!estacaoId) return;
            const { coordenada, alturaMira, ehPontoAmarracao } = evento.detail;
            // Fecha já: um segundo toque em "Salvar" não duplica a leitura.
            dialogoLeitura.fechar();
            const nova = await plantaTerraDB.criarLeitura({ estacaoId, coordenada, alturaMira, ehPontoAmarracao });
            await this._gravarNivelamento(this.estacoesComLeituras.map(item => item.estacao.id !== estacaoId ? item
                : { ...item, leituras: [...item.leituras, nova] }));
        });

        dialogoLeitura.addEventListener("leitura-editada", async evento => {
            const { id, coordenada, alturaMira, ehPontoAmarracao } = evento.detail;
            await this._gravarNivelamento(this.estacoesComLeituras.map(item => ({
                ...item,
                leituras: item.leituras.map(l => l.id !== id ? l
                    : { ...l, coordenada, altura_mira: alturaMira, eh_ponto_amarracao: ehPontoAmarracao })
            })));
            dialogoLeitura.fechar();
        });

        lista.addEventListener("corrigir-alturas-solicitado", async evento => {
            const pergunta = `Dividir por 100 as ${evento.detail.quantidade} leituras acima de 10 m (ex.: 150 m vira 150 cm)? ` +
                "As demais não mudam. Se estiver em dúvida, cancele e faça um backup antes (menu ⋮).";
            if (!confirm(pergunta)) return;
            await this._gravarNivelamento(corrigirAlturasDigitadasEmCm(this.estacoesComLeituras));
        });
    }

    _itemDaEstacao(estacaoId) {
        return this.estacoesComLeituras.find(item => item.estacao.id === estacaoId);
    }

    /** Recalcula as altitudes (docs/especificacao.md secao 4), grava tudo de uma vez e redesenha. */
    async _gravarNivelamento(estacoesComLeituras) {
        await plantaTerraDB.salvarNivelamento(recalcularNivelamento(estacoesComLeituras));
        // Curvas já desenhadas ficariam desatualizadas.
        this.mapaElemento.definirIsolinhas([]);
        await this.recarregarTudo();
    }

    _renderizarListaEstacoes() {
        this.querySelector("lista-estacoes").estacoes = this.estacoesComLeituras;
    }

    // ---------------- Curvas de nível ----------------

    _wireCurvasDeNivel() {
        this.querySelector('[data-acao="gerar-curvas"]').addEventListener("click", () => {
            const estacoes = this._estacoesNoMapa();
            const pontos = consolidarPontosDoProjeto(estacoes);

            if (pontos.length < 3) {
                alert("São necessárias ao menos 3 leituras para gerar curvas de nível. " +
                    (this._estacaoNoMapa
                        ? `A estação escolhida tem ${pontos.length} leitura(s).\n\n`
                        : `Este projeto tem ${estacoes.length} estação(ões) e ${pontos.length} leitura(s).\n\n`) +
                    "A estação é só o lugar do laser. Para cada ponto medido com a régua, toque em \"+ Leitura nesta estação\".");
                return;
            }

            const { isolinhas } = gerarCurvasDeNivel(pontos, this.trilhaAtiva?.poligono ?? null);
            this.mapaElemento.definirIsolinhas(isolinhas);

            const mostradas = new Set(estacoes.flatMap(item => item.leituras.map(l => l.id)));
            const destoantes = leiturasDestoantes(this.estacoesComLeituras).filter(l => mostradas.has(l.id));
            if (destoantes.length > 0) {
                const nomes = destoantes.map(l => `${l.nome ? `${l.nome}: ` : ""}mira ${formatarCentimetros(l.altura_mira)}`);
                alert(`Atenção: ${destoantes.length} leitura(s) muito diferente(s) das outras distorce(m) as curvas:\n` +
                    `${nomes.join("\n")}\n\nConfira com "✏️ Editar" e gere as curvas de novo.`);
            }

            if (isolinhas.length === 0) {
                const altitudes = pontos.map(p => p.altitude);
                alert(Math.max(...altitudes) - Math.min(...altitudes) < 0.001
                    ? "Todas as leituras têm a mesma altitude: não há desnível para desenhar curvas."
                    : "Nenhuma curva apareceu. Confira se as leituras estão dentro do perímetro principal do projeto " +
                      "(as curvas são recortadas por ele) e se não estão todas em linha reta ou no mesmo lugar.");
            }
        });
    }

    // ---------------- SAF / linhas de plantio ----------------

    disconnectedCallback() {
        this._pararAndar?.();
    }

    // ---------------- Navegação entre vistas (docs/especificacao.md secao 14.10) ----------------

    /**
     * O projeto tem uma tela de entrada (três cartões) e uma vista por assunto:
     * perímetro, estações de nível e SAF. A última vista é lembrada para que o
     * app reabra no lugar onde a pessoa estava (muitas vezes, a agrofloresta).
     */
    _wireNavegacao() {
        const entrada = this.querySelector(".vista-entrada");
        const secoes = this.querySelector(".secoes-padrao");
        const vistaSaf = this.querySelector(".vista-saf");
        const painelInferior = this.querySelector(".painel-inferior");
        const botaoAmpliar = this.querySelector('[data-acao="mapa-ampliar"]');

        this._vista = "entrada";

        this._irParaVista = async vista => {
            this.querySelector("dialogo-planta-metro")?.fechar();
            this.classList.remove("foco-metro");
            this._esquecerMetro();
            if (this._vista === "saf" && vista !== "saf") {
                this._pararAndar();
                this.mapaElemento.limparLinhasDestacadas();
            }
            this._vista = vista;
            if (vista !== "estacoes") {
                this.querySelector("lista-estacoes").selecionar(null);
                this.mapaElemento.destacarLeitura(null);
                this._mostrarSoEstacao(null);
            }

            entrada.hidden = vista !== "entrada";
            secoes.hidden = vista !== "perimetro" && vista !== "estacoes";
            secoes.querySelectorAll("[data-vista-secao]").forEach(secao => {
                secao.hidden = secao.dataset.vistaSecao !== vista;
            });
            vistaSaf.hidden = vista !== "saf";
            painelInferior.classList.toggle("painel-saf", vista === "saf");
            this.classList.toggle("vista-saf-ativa", vista === "saf");
            botaoAmpliar.hidden = vista !== "saf";
            this._definirMapaAmpliado(false);

            // As migalhas mudam a altura do cabeçalho (e a do mapa): vêm antes do enquadramento.
            this._renderizarMigalhas();
            if (vista === "saf") {
                await this._abrirVistaSaf();
            } else {
                this._enquadrarVista();
            }
            this._lembrarLugar();
            this._renderizarMigalhas();
        };

        this._definirMapaAmpliado = ampliado => {
            this.classList.toggle("mapa-ampliado", ampliado);
            botaoAmpliar.textContent = ampliado ? "⤡" : "⤢";
            botaoAmpliar.setAttribute("aria-label", ampliado ? "Reduzir mapa" : "Ampliar mapa");
            // O contêiner muda de tamanho por CSS; o mapa precisa recalcular o canvas.
            requestAnimationFrame(() => this.mapaElemento.invalidarTamanho());
        };

        botaoAmpliar.addEventListener("click", () => {
            this._definirMapaAmpliado(!this.classList.contains("mapa-ampliado"));
        });

        // Migalhas: "projeto" volta à entrada; os demais níveis só fecham o painel de plantas (se aberto).
        this.querySelector(".migalhas").addEventListener("click", evento => {
            const nivel = evento.target.closest("[data-nivel]")?.dataset.nivel;
            if (!nivel) return;
            if (nivel === "projeto") this._irParaVista("entrada");
            else {
                this.querySelector("dialogo-planta-metro")?.fechar();
                this._esquecerMetro();
            }
        });

        entrada.querySelectorAll("[data-vista]").forEach(cartao => {
            cartao.addEventListener("click", () => this._irParaVista(cartao.dataset.vista));
        });

        // "←": numa vista volta para a entrada; na entrada volta para a lista de projetos.
        this.querySelector(".cabecalho-projeto > .botao-voltar").addEventListener("click", evento => {
            // "←" fecha primeiro a camada que estiver por cima (painel de plantas, editor de pontos);
            // sem isso a tela mudava por baixo e a camada ficava presa por cima da entrada.
            const painelPlantas = this.querySelector("dialogo-planta-metro");
            if (painelPlantas?.aberto) {
                evento.preventDefault();
                painelPlantas.fechar();
                return;
            }
            if (this._metroEscolhido) {
                evento.preventDefault();
                this._esquecerMetro();
                return;
            }
            if (this._editorPontos?.aberto) {
                evento.preventDefault();
                // Mesmo caminho do botão "Fechar" do editor (confirma se houver alterações).
                this._editorPontos.querySelector('[data-acao="fechar-editar-pontos"]').click();
                return;
            }
            if (this._vista !== "entrada") {
                evento.preventDefault();
                this._irParaVista("entrada");
            } else {
                localStorage.removeItem(CHAVE_ULTIMO_LUGAR);
            }
        });
    }

    _lembrarLugar() {
        try {
            localStorage.setItem(CHAVE_ULTIMO_LUGAR, JSON.stringify({
                projetoId: this.projetoId,
                vista: this._vista,
                safId: this._safAtualId ?? null
            }));
        } catch { /* armazenamento indisponível: só não reabre no mesmo lugar */ }
    }

    _lugarLembrado() {
        try {
            const lugar = JSON.parse(localStorage.getItem(CHAVE_ULTIMO_LUGAR));
            return lugar?.projetoId === this.projetoId ? lugar : null;
        } catch {
            return null;
        }
    }

    _atualizarResumos() {
        const resumo = seletor => this.querySelector(seletor);

        resumo(".resumo-perimetro").textContent = this.trilhaAtiva?.poligono?.length >= 3
            ? formatarArea(areaPoligonoMetros2(this.trilhaAtiva.poligono))
            : "ainda não mapeado";

        const totalLeituras = this.estacoesComLeituras.reduce((soma, item) => soma + (item.leituras?.length ?? 0), 0);
        resumo(".resumo-estacoes").textContent = this.estacoesComLeituras.length === 0
            ? "nenhuma estação ainda"
            : `${this.estacoesComLeituras.length} estação(ões) · ${totalLeituras} leitura(s)`;

        // A numeração das linhas recomeça em cada SAF: conta por SAF e soma.
        const total = this.safsComLinhas.map(({ linhas }) => resumirLinhas(linhas))
            .reduce((soma, r) => ({ linhas: soma.linhas + r.linhas, metros: soma.metros + r.metros }), { linhas: 0, metros: 0 });
        const safs = this.safsComLinhas.length;
        resumo(".resumo-saf").textContent = safs === 0
            ? "nenhum SAF importado ainda"
            : `${safs} ${safs === 1 ? "SAF" : "SAFs"} · ${descreverResumoLinhas(total)}`;
    }

    // ---------------- Vista SAF: matriz + modo "Andar" (docs/especificacao.md secoes 14.5a, 14.9) ----------------

    async _abrirVistaSaf() {
        const lugar = this._lugarLembrado();
        if (lugar?.safId && !this._safAtualId) this._safAtualId = lugar.safId;
        await this._recarregarVistaSaf({ ajustarZoom: true });
    }

    /**
     * Lê do banco linhas e plantas de TODOS os SAFs (o "Andar" muda de SAF
     * sozinho conforme a pessoa se move) e desenha seletor, matriz e mapa.
     */
    async _recarregarVistaSaf({ ajustarZoom = false } = {}) {
        const safsComLinhas = (await plantaTerraDB.listarTodasLinhasDoProjeto(this.projetoId))
            .filter(({ linhas }) => linhas.length > 0);
        const todasLinhas = safsComLinhas.flatMap(({ linhas }) => linhas);
        const plantasPorLinha = await Promise.all(todasLinhas.map(l => plantaTerraDB.listarPlantasDaLinha(l.id)));

        // O diálogo de planta lê estes dois mapas.
        this._linhasDoSafEmEdicaoPorId = new Map(todasLinhas.map(l => [l.id, l]));
        this._plantasPorLinhaEmEdicao = new Map(todasLinhas.map((l, i) => [l.id, plantasPorLinha[i]]));

        this._dadosSaf = safsComLinhas.map(({ saf, linhas }) => ({ saf, linhas, matriz: calcularMatrizSaf(linhas) }));
        this._quadradosSaf = this._dadosSaf.flatMap(({ saf, matriz }) =>
            matriz.linhasLogicas.flatMap(fileira => fileira.quadrados.map(q => ({ ...q, safId: saf.id, chave: `${q.linhaId}|${q.indiceMetro}` })))
        );
        this.querySelector("andar-gps").quadrados = this._quadradosSaf;

        if (!this._dadosSaf.some(d => d.saf.id === this._safAtualId)) {
            this._safAtualId = this._dadosSaf[0]?.saf.id ?? null;
        }
        this._renderizarVistaSaf({ ajustarZoom });
    }

    _renderizarVistaSaf({ ajustarZoom = false } = {}) {
        const vista = this.querySelector(".vista-saf");
        const seletor = vista.querySelector(".saf-seletor");
        const info = vista.querySelector(".editor-saf-info");
        const matrizElemento = vista.querySelector("matriz-saf");

        const atual = this._dadosSaf.find(d => d.saf.id === this._safAtualId);
        if (!atual) {
            seletor.innerHTML = "";
            info.textContent = "Nenhum SAF com linhas de plantio ainda. Use o menu ⋮ → Importar → KMZ/KML.";
            matrizElemento.limpar();
            this.mapaElemento.limparLinhasDestacadas();
            return;
        }

        seletor.hidden = this._dadosSaf.length < 2;
        seletor.innerHTML = this._dadosSaf.map(({ saf }) => `
            <button type="button" class="saf-chip${saf.id === this._safAtualId ? " saf-chip-ativo" : ""}" data-saf-id="${saf.id}">
                ${escaparHtml(saf.nome)}
            </button>`).join("");

        info.textContent = descreverResumoLinhas(resumirLinhas(atual.linhas));

        matrizElemento.definir({ matriz: atual.matriz, plantasPorLinha: this._plantasPorLinhaEmEdicao });

        const partesParaMapa = atual.linhas.map(linha => {
            const plantasPorMetro = agruparPlantasPorMetro(this._plantasPorLinhaEmEdicao.get(linha.id));
            const { segmentos } = dividirEmMetros(linha.geometria);
            const pontosPlantados = [...plantasPorMetro.entries()]
                .map(([indiceMetro, plantasDoMetro]) => ({ indiceMetro, coordenada: segmentos[indiceMetro]?.meio, plantas: plantasDoMetro }))
                .filter(ponto => ponto.coordenada);
            return { linha, pontosPlantados };
        });
        this.mapaElemento.destacarLinhas(partesParaMapa, { ajustarZoom });

        this._aplicarMarcasAndar();
        this._renderizarMigalhas();
        this._atualizarResumoMetro?.();
    }

    _escolherSaf(safId, { ajustarZoom = true } = {}) {
        if (safId === this._safAtualId) return;
        this._esquecerMetro?.();
        this._safAtualId = safId;
        this._renderizarVistaSaf({ ajustarZoom });
        this._lembrarLugar();
    }

    // Plantas mudam na vista SAF: recarrega mantendo a rolagem da matriz.
    async _recarregarAposMudarPlantas() {
        await this._recarregarVistaSaf();
    }

    /**
     * Liga os componentes da vista SAF entre si: <andar-gps> (onde a pessoa está),
     * <matriz-saf> (as fileiras) e o mapa. Cada um só conhece os próprios eventos.
     */
    _wireVistaSaf() {
        const vista = this.querySelector(".vista-saf");
        const matriz = vista.querySelector("matriz-saf");
        const andar = vista.querySelector("andar-gps");
        const abas = vista.querySelectorAll(".saf-modo");

        const definirAba = modo => abas.forEach(aba => aba.classList.toggle("saf-modo-ativo", aba.dataset.modo === modo));

        this._pararAndar = () => {
            andar.parar();
            matriz.modoAndar = false;
            definirAba("atual");
            this.mapaElemento?.limparModoAndar();
            this._ultimaAvaliacaoAndar = null;
            this._aplicarMarcasAndar();
        };

        abas.forEach(aba => aba.addEventListener("click", () => {
            if (aba.dataset.modo === "andar") {
                if (andar.ativo) return;
                andar.iniciar();
                matriz.modoAndar = andar.ativo;
                if (andar.ativo) definirAba("andar");
            } else {
                this._pararAndar();
            }
        }));

        // Mapa e matriz seguem o que o <andar-gps> informa.
        andar.addEventListener("posicao", evento => {
            const { posicao, proximos, maisProximo, atuando, centralizar, primeiroSinal } = evento.detail;
            this._ultimaAvaliacaoAndar = { proximos, maisProximo };
            this.mapaElemento.definirPosicaoUsuario(posicao);
            // Zoom de aproximação só no primeiro sinal; depois vale o zoom da pessoa.
            if (centralizar) this.mapaElemento.seguirPosicao(posicao.lat, posicao.lon, primeiroSinal ? 21 : null);

            if (atuando) this._escolherSaf(maisProximo.safId, { ajustarZoom: false });
            this._aplicarMarcasAndar();
            if (atuando) matriz.rolarPara(maisProximo.chave);

            const plantado = q => (this._plantasPorLinhaEmEdicao.get(q.linhaId) ?? []).some(p => p.indice_metro === q.indiceMetro);
            this.mapaElemento.definirMetrosProximos(
                proximos.map(q => ({ chave: q.chave, indiceMetro: q.indiceMetro, coordenada: q.coordenada, plantado: plantado(q) })),
                maisProximo?.chave ?? null,
                chave => this._abrirMetroPorChave(chave)
            );
        });
        andar.addEventListener("rumo", evento => this.mapaElemento.girarParaRumo(evento.detail.graus));
        andar.addEventListener("rumo-ativo", evento => this.mapaElemento.definirRotacaoAutomatica(evento.detail.ativo));

        // A pessoa pegou o controle: tocar/rolar a matriz, trocar de SAF ou arrastar o mapa pausa o GPS-guia.
        matriz.addEventListener("controle-assumido", () => andar.assumirControle());
        this.mapaElemento.aoArrastarManualmente(() => andar.assumirControle());

        vista.querySelector(".saf-seletor").addEventListener("click", evento => {
            const chip = evento.target.closest("[data-saf-id]");
            if (!chip) return;
            andar.assumirControle();
            this._escolherSaf(chip.dataset.safId);
        });

        // Tocar numa célula leva o mapa até o metro e mostra o que há nele.
        matriz.addEventListener("metro-tocado", evento => {
            const { linhaId, indiceMetro, coordenada } = evento.detail;
            this._tocarMetro(this._linhasDoSafEmEdicaoPorId.get(linhaId), indiceMetro, coordenada);
        });

        this._aplicarMarcasAndar = () => {
            const avaliacao = this._ultimaAvaliacaoAndar;
            matriz.marcarProximos(avaliacao?.proximos.map(q => q.chave) ?? [], avaliacao?.maisProximo?.chave ?? null);
        };

        this._abrirMetroPorChave = chave => {
            const quadrado = this._quadradosSaf.find(q => q.chave === chave);
            if (!quadrado) return;
            andar.assumirControle();
            this._escolherSaf(quadrado.safId, { ajustarZoom: false });
            this._tocarMetro(this._linhasDoSafEmEdicaoPorId.get(quadrado.linhaId), quadrado.indiceMetro, quadrado.coordenada);
        };
    }

    /**
     * Importação de KMZ/KML: aqui ficam a leitura do arquivo e a gravação; a
     * pré-visualização é o <dialogo-importar-saf>.
     */
    _wireSaf() {
        const dialogo = this.querySelector("dialogo-importar-saf");

        this.querySelector('[data-acao="importar-arquivo-saf"]').addEventListener("change", async evento => {
            const arquivo = evento.target.files[0];
            evento.target.value = "";
            if (!arquivo) return;

            try {
                dialogo.abrir(await analisarArquivoParaImportacao(arquivo));
            } catch (erro) {
                alert(`Não foi possível ler o arquivo: ${erro.message}`);
            }
        });

        dialogo.addEventListener("importacao-confirmada", async evento => {
            await importarParaProjeto(this.projetoId, evento.detail.safsEncontradas, evento.detail.elementosContexto);
            dialogo.fechar();
            await this.recarregarTudo();
        });

        this._wireDialogoPlanta();
    }

    /**
     * Diálogo das plantas de um metro: o componente <dialogo-planta-metro> só
     * mostra e avisa; aqui ficam o banco, o mapa e a recarga dos dados.
     */
    _wireDialogoPlanta() {
        const dialogo = this.querySelector("dialogo-planta-metro");

        const resumo = this.querySelector("resumo-metro");
        const nomeDaLinha = linha => linha.numero_linha !== null ? `Linha ${linha.numero_linha}` : linha.nome_original;
        // Com mais de um SAF no projeto, "Linha 1" sozinho é ambíguo.
        const prefixoDoSaf = linha => {
            const saf = this.safsComLinhas.find(item => item.saf.id === linha.saf_id)?.saf;
            return this.safsComLinhas.length > 1 && saf ? `${saf.nome} · ` : "";
        };
        const plantasDoMetroDe = (linha, indiceMetro) =>
            (this._plantasPorLinhaEmEdicao.get(linha.id) ?? []).filter(p => p.indice_metro === indiceMetro);

        // Marca o metro na matriz e mostra no mapa onde ele fica (rótulo + zoom de 1 m), para a pessoa se situar no campo.
        const apontarMetro = (linha, indiceMetro) => {
            const matriz = this.querySelector("matriz-saf");
            matriz.selecionar(`${linha.id}|${indiceMetro}`);
            // O mapa e a matriz mudam de tamanho por CSS: só depois disso centraliza e confere se a célula segue à vista.
            requestAnimationFrame(() => {
                this.mapaElemento.invalidarTamanho();
                this.mapaElemento.destacarSegmentoAtivo(this._coordenadaMetroAtual, {
                    rotulo: `${prefixoDoSaf(linha)}${nomeDaLinha(linha)} · metro ${indiceMetro}`,
                    zoomMinimo: 21
                });
                matriz.garantirVisivel(`${linha.id}|${indiceMetro}`);
            });
        };

        /*
         * Tela pequena, em dois passos: o toque no metro mostra o resumo ao lado do mapa (a matriz continua, dá para
         * seguir tocando em outros); o toque no resumo abre a edição. Na tela larga a edição abre direto ao lado.
         */
        this._tocarMetro = (linha, indiceMetro, coordenada) => {
            if (window.matchMedia(TELA_LARGA).matches) {
                this._abrirDialogoMetro(linha, indiceMetro, coordenada);
                return;
            }
            if (coordenada) this._coordenadaMetroAtual = coordenada;
            this._metroEscolhido = { linhaId: linha.id, indiceMetro, coordenada: this._coordenadaMetroAtual };
            this._atualizarResumoMetro();
            apontarMetro(linha, indiceMetro);
        };

        this._atualizarResumoMetro = () => {
            if (!this._metroEscolhido) return;
            const { linhaId, indiceMetro } = this._metroEscolhido;
            const linha = this._linhasDoSafEmEdicaoPorId.get(linhaId);
            if (!linha) {
                this._esquecerMetro();
                return;
            }
            resumo.definir({ titulo: nomeDaLinha(linha), metro: indiceMetro, plantas: plantasDoMetroDe(linha, indiceMetro) });
            resumo.hidden = false;
            this.classList.add("metro-escolhido");
        };

        /** Volta à matriz sem metro escolhido (o mapa recupera a largura toda). */
        this._esquecerMetro = () => {
            if (!this._metroEscolhido) return;
            this._metroEscolhido = null;
            resumo.hidden = true;
            this.classList.remove("metro-escolhido");
            this.querySelector("matriz-saf").selecionar(null);
            this.mapaElemento.limparSegmentoAtivo();
            requestAnimationFrame(() => this.mapaElemento.invalidarTamanho());
        };

        resumo.addEventListener("detalhe-solicitado", () => {
            const { linhaId, indiceMetro, coordenada } = this._metroEscolhido;
            this._abrirDialogoMetro(this._linhasDoSafEmEdicaoPorId.get(linhaId), indiceMetro, coordenada);
        });

        this._abrirDialogoMetro = async (linha, indiceMetro, coordenada) => {
            this._linhaAtualParaPlanta = linha;
            this._metroEmEdicao = indiceMetro;
            if (coordenada) this._coordenadaMetroAtual = coordenada;

            // Modo foco: o painel de plantas ocupa o resto da tela (na tela pequena a matriz some até fechar),
            // para a pessoa ver onde está o metro sem o painel cobrir o mapa.
            this.classList.add("foco-metro");
            this._rotuloMetroAberto = `${nomeDaLinha(linha)} · metro ${indiceMetro}`;
            apontarMetro(linha, indiceMetro);

            const plantasDoMetro = plantasDoMetroDe(linha, indiceMetro);
            // As espécies dessas plantas (capa e nome científico dos cards) vêm da biblioteca, que é global e pode ter mudado.
            const registros = await obterRegistros(plantasDoMetro.map(p => p.especie_id));
            await dialogo.abrir({
                titulo: `${prefixoDoSaf(linha)}${nomeDaLinha(linha)} — metro ${indiceMetro}`,
                plantas: plantasDoMetro,
                especies: new Map([...registros].map(([id, registro]) => [id, especieDoRegistro(registro)]))
            });
            this._renderizarMigalhas();
        };

        dialogo.addEventListener("fechado", () => {
            this.classList.remove("foco-metro");
            // Voltando para o resumo: ele reflete o que acabou de ser editado.
            this._atualizarResumoMetro();
            requestAnimationFrame(() => this.mapaElemento.invalidarTamanho());
            this._renderizarMigalhas();
            // Se o GPS estava guiando, a matriz volta já na posição certa.
            const andar = this.querySelector("andar-gps");
            const maisProximo = this._ultimaAvaliacaoAndar?.maisProximo;
            if (andar?.seguindo && maisProximo) this.querySelector("matriz-saf").rolarPara(maisProximo.chave);
        });

        // Sugestões da biblioteca enquanto se digita a espécie (as com ficha completa primeiro).
        dialogo.buscarEspecies = async texto => (await buscarCatalogo(texto, { limite: 12, filtros: { nivel: "especie" } })).itens.map(especieDoRegistro);

        dialogo.addEventListener("planta-adicionada", async evento => {
            await plantaTerraDB.criarPlanta({
                linhaId: this._linhaAtualParaPlanta.id,
                indiceMetro: this._metroEmEdicao,
                ...evento.detail
            });
            await this._recarregarAposMudarPlantas();
            this._abrirDialogoMetro(this._linhaAtualParaPlanta, this._metroEmEdicao);
        });

        // Edição de uma planta já adicionada, ou "atualizar a existente" ao repetir a espécie no metro.
        dialogo.addEventListener("planta-atualizada", async evento => {
            const { id, parcial, ...dados } = evento.detail;
            const existente = (this._plantasPorLinhaEmEdicao.get(this._linhaAtualParaPlanta.id) ?? []).find(p => p.id === id);
            if (!existente) return;
            await plantaTerraDB.atualizarPlanta(aplicarDadosNaPlanta(existente, dados, { parcial }));
            await this._recarregarAposMudarPlantas();
            this._abrirDialogoMetro(this._linhaAtualParaPlanta, this._metroEmEdicao);
        });

        dialogo.addEventListener("planta-removida", async evento => {
            await plantaTerraDB.removerPlanta(evento.detail.id);
            await this._recarregarAposMudarPlantas();
            this._abrirDialogoMetro(this._linhaAtualParaPlanta, this._metroEmEdicao);
        });
    }
}

customElements.define("painel-projeto", PainelProjeto);
