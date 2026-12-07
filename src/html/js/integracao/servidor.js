/**
 * Envio OPCIONAL de um projeto a um servidor que a própria pessoa configura (docs/especificacao.md §13).
 *
 * O app continua funcionando sozinho: sem configuração este módulo não faz nenhuma requisição. O servidor
 * é qualquer um que fale OpenID Connect (código de autorização com PKCE) e receba o envio por `POST`
 * em `<endereço>/entrada/<chave>/`. Nada aqui conhece um servidor específico.
 *
 * Só sai o que a pessoa manda, **um projeto por vez** (com as fichas de espécie que ele usa), e só depois
 * de ela ver o resumo do que vai. O token fica na sessão do navegador (some ao fechar), nunca no IndexedDB.
 */
import { montarBackup } from "../db/exportador_projeto.js";

const CHAVE_CONFIG = "plantaTerraServidor";            // localStorage: preferência, não dado de domínio
const CHAVE_TOKEN = "plantaTerraServidorToken";        // sessionStorage
const CHAVE_PENDENTE = "plantaTerraServidorPendente";  // sessionStorage: entrada em andamento
export const ENTRADA_PADRAO = "plantaterra.projeto";
/** Limite de corpo que os servidores costumam aceitar; acima disso o envio nem sai. */
export const LIMITE_ENVIO = 5 * 1024 * 1024;

export class ErroServidor extends Error {
    constructor(codigo, mensagem) {
        super(mensagem);
        this.codigo = codigo;
    }
}

// ---------------- Configuração ----------------

export function lerConfig() {
    try {
        const config = JSON.parse(localStorage.getItem(CHAVE_CONFIG) ?? "null");
        return config?.endereco && config?.clientId ? config : null;
    } catch {
        return null;
    }
}

/** Valida e normaliza o que a pessoa digitou; devolve `{ config }` ou `{ erro }`. */
export function validarConfig({ endereco, clientId, entrada, organizacao }) {
    let url;
    try {
        url = new URL(String(endereco ?? "").trim());
    } catch {
        return { erro: "O endereço do servidor não é válido." };
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
        return { erro: "O servidor precisa usar https (http só em localhost)." };
    }
    const id = String(clientId ?? "").trim();
    if (!id) return { erro: "Informe o identificador do app, que quem cuida do servidor registra." };
    const chave = String(entrada ?? "").trim() || ENTRADA_PADRAO;
    if (!/^[\w.-]+$/.test(chave)) return { erro: "A chave de entrada só pode ter letras, números, ponto, hífen e sublinhado." };
    return { config: { endereco: url.origin + url.pathname.replace(/\/+$/, ""), clientId: id, entrada: chave, organizacao: String(organizacao ?? "").trim() } };
}

export function gravarConfig(config) {
    localStorage.setItem(CHAVE_CONFIG, JSON.stringify(config));
    sessionStorage.removeItem(CHAVE_TOKEN);   // outro servidor ou app: o token antigo não vale
}

export function esquecerServidor() {
    localStorage.removeItem(CHAVE_CONFIG);
    sessionStorage.removeItem(CHAVE_TOKEN);
    sessionStorage.removeItem(CHAVE_PENDENTE);
}

/** O endereço a que o servidor devolve a pessoa: o do próprio app, sem consulta nem fragmento. */
export function enderecoDeRetorno() {
    return location.origin + location.pathname;
}

// ---------------- Entrada (OpenID Connect com PKCE) ----------------

function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const aleatorio = n => base64url(crypto.getRandomValues(new Uint8Array(n)));

/** `code_challenge` do PKCE método S256 (RFC 7636). */
export async function desafioS256(verificador) {
    return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador))));
}

async function descobrir(config) {
    let resposta;
    try {
        resposta = await fetch(`${config.endereco}/.well-known/openid-configuration`);
    } catch {
        throw new ErroServidor("sem-conexao", "Não foi possível falar com o servidor. Confira o endereço e a conexão.");
    }
    if (!resposta.ok) throw new ErroServidor("servidor", "O endereço não parece ser de um servidor compatível.");
    const dados = await resposta.json();
    if (!dados.authorization_endpoint || !dados.token_endpoint) throw new ErroServidor("servidor", "O servidor não informou como entrar.");
    return dados;
}

/** Leva a pessoa à tela de entrada do servidor. Guarda onde ela estava para voltar. */
export async function iniciarEntrada(config) {
    const meta = await descobrir(config);
    const verificador = aleatorio(48);
    const estado = aleatorio(16);
    sessionStorage.setItem(CHAVE_PENDENTE, JSON.stringify({ verificador, estado, token: meta.token_endpoint, volta: location.hash }));
    const consulta = new URLSearchParams({
        response_type: "code", client_id: config.clientId, redirect_uri: enderecoDeRetorno(),
        scope: `openid entrada:${config.entrada}`, state: estado,
        code_challenge: await desafioS256(verificador), code_challenge_method: "S256"
    });
    location.assign(`${meta.authorization_endpoint}?${consulta}`);
}

/**
 * Chamar ao abrir o app: se a pessoa acabou de voltar do servidor (`?code=…&state=…`), troca o código pelo
 * token e limpa o endereço. Sem entrada em andamento não faz nada (nenhuma requisição).
 * @returns {Promise<{ voltou: boolean, erro?: string }>}
 */
export async function concluirEntradaSeVoltou() {
    const consulta = new URLSearchParams(location.search);
    const pendente = JSON.parse(sessionStorage.getItem(CHAVE_PENDENTE) ?? "null");
    if (!pendente || !(consulta.has("code") || consulta.has("error"))) return { voltou: false };

    sessionStorage.removeItem(CHAVE_PENDENTE);
    history.replaceState(null, "", enderecoDeRetorno() + (pendente.volta || ""));   // limpa code/state do endereço
    if (consulta.get("state") !== pendente.estado) return { voltou: true, erro: "A resposta do servidor não confere com o pedido. Tente entrar de novo." };
    if (consulta.has("error")) return { voltou: true, erro: "A autorização foi negada ou cancelada." };

    const config = lerConfig();
    if (!config) return { voltou: true, erro: "A configuração do servidor foi perdida. Configure de novo." };
    try {
        const resposta = await fetch(pendente.token, {
            method: "POST",
            body: new URLSearchParams({
                grant_type: "authorization_code", code: consulta.get("code"), redirect_uri: enderecoDeRetorno(),
                client_id: config.clientId, code_verifier: pendente.verificador
            })
        });
        const dados = await resposta.json();
        if (!resposta.ok || !dados.access_token) return { voltou: true, erro: "O servidor não aceitou a entrada. Tente de novo." };
        sessionStorage.setItem(CHAVE_TOKEN, JSON.stringify({ valor: dados.access_token, expira: Date.now() + (dados.expires_in ?? 300) * 1000 - 15000 }));
        return { voltou: true };
    } catch {
        return { voltou: true, erro: "Não foi possível concluir a entrada: o servidor não respondeu ou não aceita este app (origem https registrada)." };
    }
}

export function conectado() {
    try {
        const token = JSON.parse(sessionStorage.getItem(CHAVE_TOKEN) ?? "null");
        return Boolean(token && token.expira > Date.now());
    } catch {
        return false;
    }
}

export function sairDoServidor() {
    sessionStorage.removeItem(CHAVE_TOKEN);
}

// ---------------- Envio ----------------

/** Monta o que iria e um resumo para a pessoa conferir ANTES de enviar. Não faz requisição. */
export async function prepararEnvio(projetoId) {
    const pacote = await montarBackup({ projetoIds: [projetoId] });
    const corpo = JSON.stringify(pacote);
    const projeto = pacote.projetos[0];
    const plantas = projeto.safs.reduce((n, s) => n + s.linhas.reduce((m, l) => m + l.plantas.length, 0), 0);
    return {
        corpo,
        tamanho: new Blob([corpo]).size,
        resumo: {
            trilhas: projeto.trilhas.length, estacoes: projeto.estacoes.length,
            safs: projeto.safs.length, plantas, especies: pacote.especies.length
        }
    };
}

/** Envia o corpo já conferido. Lança `ErroServidor` com um código que a tela sabe explicar. */
export async function enviar(config, corpo) {
    const token = JSON.parse(sessionStorage.getItem(CHAVE_TOKEN) ?? "null");
    if (!token || token.expira <= Date.now()) throw new ErroServidor("nao-autorizado", "A entrada no servidor expirou. Entre de novo.");
    if (new Blob([corpo]).size > LIMITE_ENVIO) throw new ErroServidor("grande", "O projeto passa de 5 MB e o servidor não vai aceitar.");
    let resposta;
    try {
        resposta = await fetch(`${config.endereco}/entrada/${encodeURIComponent(config.entrada)}/`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token.valor}`, "Content-Type": "application/json",
                ...(config.organizacao ? { "X-Organizacao": config.organizacao } : {})
            },
            body: corpo
        });
    } catch {
        throw new ErroServidor("sem-conexao", "Sem conexão com o servidor (ou ele não aceita este app). Nada foi enviado; tente de novo mais tarde.");
    }
    if (resposta.status === 401) {
        sessionStorage.removeItem(CHAVE_TOKEN);
        throw new ErroServidor("nao-autorizado", "O servidor não reconheceu a entrada. Entre de novo.");
    }
    const dados = await resposta.json().catch(() => ({}));
    if (resposta.status === 422) throw new ErroServidor("recusado", `O servidor recusou o envio: ${dados.error ?? "formato não aceito"}`);
    if (resposta.status === 413) throw new ErroServidor("grande", "O servidor diz que o envio é grande demais.");
    if (!resposta.ok) throw new ErroServidor("servidor", "O servidor não conseguiu gravar. Nada foi perdido aqui; tente de novo.");
    return dados;
}

const TEXTO_RESULTADO = {
    novos: "enviado como projeto novo", atualizados: "atualizou o projeto que já estava lá",
    iguais: "o servidor já tinha exatamente este projeto", mais_antigos: "o servidor já tem uma versão mais nova deste projeto; nada foi trocado"
};

export function descreverResultado(dados) {
    const chaves = Object.keys(dados?.resultado?.projetos ?? {});
    return chaves.length ? TEXTO_RESULTADO[chaves[0]] ?? "enviado" : "enviado";
}
