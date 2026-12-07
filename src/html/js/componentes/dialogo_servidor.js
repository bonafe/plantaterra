import {
    ENTRADA_PADRAO, ErroServidor, LIMITE_ENVIO, conectado, descreverResultado, enderecoDeRetorno, enviar,
    esquecerServidor, gravarConfig, iniciarEntrada, lerConfig, prepararEnvio, sairDoServidor, validarConfig
} from "../integracao/servidor.js";

/**
 * Diálogo "Enviar para um servidor": configurar (uma vez), entrar e enviar UM projeto, mostrando antes o que vai.
 * Função simples, sem estado fora do diálogo. Só monta texto com `textContent` (nome de projeto é dado da pessoa).
 */
export function abrirDialogoServidor({ projetoId, nomeProjeto, aviso = "" }) {
    // `aviso`: mensagem para mostrar na primeira tela (ex.: a volta do servidor deu erro).
    const dialogo = document.createElement("dialog");
    dialogo.className = "dialogo-servidor";
    document.body.appendChild(dialogo);
    dialogo.addEventListener("close", () => dialogo.remove());

    const no = (tag, texto, classe) => {
        const el = document.createElement(tag);
        if (texto !== undefined) el.textContent = texto;
        if (classe) el.className = classe;
        return el;
    };
    const botao = (texto, aoClicar, classe = "") => {
        const b = no("button", texto, classe);
        b.type = "button";
        b.addEventListener("click", aoClicar);
        return b;
    };
    const tela = (...filhos) => dialogo.replaceChildren(...filhos);
    const acoes = (...botoes) => {
        const div = no("div", undefined, "acoes-formulario");
        div.append(...botoes);
        return div;
    };
    const fechar = botao("Fechar", () => dialogo.close());

    // ---- 1) configurar ----
    function telaConfig(erro = "") {
        const atual = lerConfig() ?? {};
        const campo = (rotulo, nome, valor, ajuda, tipo = "text") => {
            const label = no("label", rotulo);
            const input = document.createElement("input");
            Object.assign(input, { type: tipo, name: nome, value: valor ?? "", autocomplete: "off", spellcheck: false });
            label.append(input);
            if (ajuda) label.append(no("small", ajuda, "ajuda-campo"));
            return label;
        };
        const form = document.createElement("form");
        form.append(
            no("h2", "Servidor"),
            no("p", "Um servidor opcional que você escolhe para guardar cópias dos seus projetos. O PlantaTerra funciona do mesmo jeito sem ele.", "ajuda-campo"),
            campo("Endereço do servidor", "endereco", atual.endereco, "Começa com https://"),
            campo("Identificador do app", "clientId", atual.clientId, "Quem cuida do servidor registra este app e informa o identificador."),
            campo("Chave de entrada", "entrada", atual.entrada ?? ENTRADA_PADRAO),
            campo("Organização (opcional)", "organizacao", atual.organizacao, "Em branco: a sua organização pessoal."),
            no("p", `Endereço de retorno que o servidor deve ter registrado: ${enderecoDeRetorno()}`, "ajuda-campo")
        );
        if (erro) {
            const p = no("p", erro, "erro-formulario");
            p.setAttribute("role", "alert");
            form.append(p);
        }
        const salvar = no("button", "Salvar", "botao-primario");
        salvar.type = "submit";
        form.append(acoes(salvar, ...(lerConfig() ? [botao("Esquecer este servidor", () => { esquecerServidor(); dialogo.close(); })] : []), fechar));
        form.addEventListener("submit", evento => {
            evento.preventDefault();
            const dados = Object.fromEntries(new FormData(form));
            const { config, erro: invalido } = validarConfig(dados);
            if (invalido) return telaConfig(invalido);
            gravarConfig(config);
            telaInicial();
        });
        tela(form);
    }

    // ---- 2) entrar ----
    function telaEntrar(mensagem = "") {
        const config = lerConfig();
        const entrar = botao("Entrar no servidor", async () => {
            entrar.disabled = true;
            try {
                await iniciarEntrada(config);
            } catch (erro) {
                telaEntrar(erro.message);
            }
        }, "botao-primario");
        tela(
            no("h2", "Entrar no servidor"),
            no("p", `Você será levado a ${config.endereco} para entrar e autorizar este app a ENVIAR projetos. A autorização não deixa o app ler nada de lá.`),
            ...(mensagem ? [Object.assign(no("p", mensagem, "erro-formulario"), { role: "alert" })] : []),
            acoes(entrar, botao("Trocar de servidor", () => telaConfig()), fechar)
        );
    }

    // ---- 3) conferir e enviar ----
    async function telaEnviar() {
        const config = lerConfig();
        tela(no("p", "Preparando o resumo…", "ajuda-campo"));
        let preparo;
        try {
            preparo = await prepararEnvio(projetoId);
        } catch (erro) {
            return tela(no("p", `Não foi possível preparar o projeto: ${erro.message}`, "erro-formulario"), acoes(fechar));
        }
        const { resumo, tamanho } = preparo;
        const tamanhoLegivel = tamanho < 1048576
            ? `${Math.max(1, Math.round(tamanho / 1024)).toLocaleString("pt-BR")} KB`
            : `${(tamanho / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
        const grande = tamanho > LIMITE_ENVIO;
        const lista = no("ul");
        for (const linha of [
            `Projeto “${nomeProjeto}”: ${resumo.trilhas} trilha(s) de perímetro, ${resumo.estacoes} estação(ões) de nível com as leituras, ${resumo.safs} SAF(s) e ${resumo.plantas} planta(s).`,
            `${resumo.especies} ficha(s) de espécie, só as que este projeto usa (capa, sem as demais fotos).`,
            `Tamanho: cerca de ${tamanhoLegivel}.`
        ]) lista.append(no("li", linha));
        const resposta = no("p", "", "ajuda-campo");
        resposta.setAttribute("role", "status");
        const botaoEnviar = botao("Enviar este projeto", async () => {
            botaoEnviar.disabled = true;
            resposta.textContent = "Enviando…";
            try {
                const dados = await enviar(config, preparo.corpo);
                resposta.textContent = `Pronto: ${descreverResultado(dados)}.`;
                botaoEnviar.hidden = true;
            } catch (erro) {
                resposta.textContent = erro.message;
                resposta.className = "erro-formulario";
                if (erro instanceof ErroServidor && erro.codigo === "nao-autorizado") return telaEntrar(erro.message);
                botaoEnviar.disabled = grande;
            }
        }, "botao-primario");
        botaoEnviar.disabled = grande;
        tela(
            no("h2", "Enviar para o servidor"),
            no("p", `Vai para ${config.endereco}. Só este projeto, nada mais:`),
            lista,
            no("p", "O perímetro e os pontos mostram onde fica a propriedade: o servidor guarda como restrito. Reenviar atualiza o mesmo projeto, não cria cópia.", "ajuda-campo"),
            ...(grande ? [Object.assign(no("p", "Passa do limite de 5 MB: o servidor não vai aceitar.", "erro-formulario"), { role: "alert" })] : []),
            resposta,
            acoes(botaoEnviar, botao("Sair do servidor", () => { sairDoServidor(); telaEntrar(); }), botao("Configurar", () => telaConfig()), fechar)
        );
    }

    function telaInicial(mensagem = "") {
        if (!lerConfig()) return telaConfig(mensagem);
        if (!conectado()) return telaEntrar(mensagem);
        return telaEnviar();
    }

    telaInicial(aviso);
    dialogo.showModal();
}
