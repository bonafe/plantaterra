/**
 * Envio OPCIONAL de um projeto a um servidor que a própria pessoa configura (docs/especificacao.md §13).
 *
 * O app continua funcionando sozinho: sem configuração este módulo não faz nenhuma requisição. O servidor
 * é qualquer um que fale OpenID Connect (código de autorização com PKCE) e receba o envio por `POST`
 * em `<endereço>/entrada/<chave>/`. Nada aqui conhece um servidor específico.
 *
 * A mecânica (PKCE, token, requisição) é o cliente copiado em `vendor/entrada-cliente/` (não editar). Este
 * módulo só traduz: nomes em português, mensagens da interface e o que é do domínio (montar um projeto).
 *
 * Só sai o que a pessoa manda, **um projeto por vez** (com as fichas de espécie que ele usa), e só depois
 * de ela ver o resumo do que vai. O token fica na sessão do navegador (some ao fechar), nunca no IndexedDB.
 */
import { montarBackup } from "../db/exportador_projeto.js";
import { createEntryClient, EntryError, DEFAULT_MAX_BYTES } from "../../vendor/entrada-cliente/entrada_cliente.js";

export const ENTRADA_PADRAO = "plantaterra.projeto";
/** Limite de corpo que os servidores costumam aceitar; acima disso o envio nem sai. */
export const LIMITE_ENVIO = DEFAULT_MAX_BYTES;

const cliente = createEntryClient({ storagePrefix: "plantaTerraServidor", defaultEntry: ENTRADA_PADRAO, maxBytes: LIMITE_ENVIO });

export class ErroServidor extends Error {
    constructor(codigo, mensagem) {
        super(mensagem);
        this.codigo = codigo;
    }
}

const MENSAGENS_CONFIG = {
    "invalid-address": "O endereço do servidor não é válido.",
    "insecure-address": "O servidor precisa usar https (http só em localhost).",
    "missing-client-id": "Informe o identificador do app, que quem cuida do servidor registra.",
    "invalid-entry": "A chave de entrada só pode ter letras, números, ponto, hífen e sublinhado."
};

const MENSAGENS_VOLTA = {
    "state-mismatch": "A resposta do servidor não confere com o pedido. Tente entrar de novo.",
    "denied": "A autorização foi negada ou cancelada.",
    "config-lost": "A configuração do servidor foi perdida. Configure de novo.",
    "token-rejected": "O servidor não aceitou a entrada. Tente de novo.",
    "token-unreachable": "Não foi possível concluir a entrada: o servidor não respondeu ou não aceita este app (origem https registrada)."
};

/** Código do cliente → código que a tela conhece e mensagem em português. */
function traduzir(erro, contexto) {
    if (!(erro instanceof EntryError)) return erro;
    const { code, detail } = erro;
    if (code === "unauthorized") return new ErroServidor("nao-autorizado", "A entrada no servidor expirou ou não foi reconhecida. Entre de novo.");
    if (code === "too-large") return new ErroServidor("grande", "O projeto passa de 5 MB ou o servidor diz que o envio é grande demais.");
    if (code === "rejected") return new ErroServidor("recusado", `O servidor recusou o envio: ${detail || "formato não aceito"}`);
    if (code === "no-connection") return new ErroServidor("sem-conexao", contexto === "entrar"
        ? "Não foi possível falar com o servidor. Confira o endereço e a conexão."
        : "Sem conexão com o servidor (ou ele não aceita este app). Nada foi enviado; tente de novo mais tarde.");
    if (code === "incompatible-server") return new ErroServidor("servidor", "O endereço não parece ser de um servidor compatível.");
    return new ErroServidor("servidor", "O servidor não conseguiu gravar. Nada foi perdido aqui; tente de novo.");
}

// ---------------- Configuração (nomes em português para o resto do app) ----------------

const paraApp = c => c && { endereco: c.address, clientId: c.clientId, entrada: c.entry, organizacao: c.organization };
const paraCliente = c => ({ address: c.endereco, clientId: c.clientId, entry: c.entrada, organization: c.organizacao });

export const lerConfig = () => paraApp(cliente.readConfig());

/** Valida e normaliza o que a pessoa digitou; devolve `{ config }` ou `{ erro }`. */
export function validarConfig({ endereco, clientId, entrada, organizacao }) {
    const r = cliente.validateConfig({ address: endereco, clientId, entry: entrada, organization: organizacao });
    return r.error ? { erro: MENSAGENS_CONFIG[r.error] } : { config: paraApp(r.config) };
}

export const gravarConfig = config => cliente.saveConfig(paraCliente(config));
export const esquecerServidor = () => cliente.forget();
export const enderecoDeRetorno = () => cliente.returnAddress();

// ---------------- Entrada ----------------

/** Leva a pessoa à tela de entrada do servidor. Guarda onde ela estava para voltar. */
export async function iniciarEntrada(config) {
    try {
        await cliente.startSignIn(paraCliente(config));
    } catch (erro) {
        throw traduzir(erro, "entrar");
    }
}

/** Chamar ao abrir o app. @returns {Promise<{ voltou: boolean, erro?: string }>} */
export async function concluirEntradaSeVoltou() {
    const r = await cliente.finishSignInIfReturned();
    return r.error ? { voltou: r.returned, erro: MENSAGENS_VOLTA[r.error] } : { voltou: r.returned };
}

export const conectado = () => cliente.signedIn();
export const sairDoServidor = () => cliente.signOut();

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
    try {
        return await cliente.send(paraCliente(config), corpo);
    } catch (erro) {
        throw traduzir(erro, "enviar");
    }
}

const TEXTO_RESULTADO = {
    novos: "enviado como projeto novo", atualizados: "atualizou o projeto que já estava lá",
    iguais: "o servidor já tinha exatamente este projeto", mais_antigos: "o servidor já tem uma versão mais nova deste projeto; nada foi trocado"
};

export function descreverResultado(dados) {
    const chaves = Object.keys(dados?.resultado?.projetos ?? {});
    return chaves.length ? TEXTO_RESULTADO[chaves[0]] ?? "enviado" : "enviado";
}
