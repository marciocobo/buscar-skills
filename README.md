# buscar-skills

Skill para agentes de IA (como o Claude Code) que busca outras skills no [skills.sh](https://skills.sh), avalia a segurança delas e só instala com a sua autorização.

## Instalação

Requer [Node.js](https://nodejs.org) 22.20 ou mais novo (`node --version`).

### 1. Instalar a skill

```bash
# Para todos os projetos
npx skills add marciocobo/buscar-skills --skill buscar-skills -a claude-code -g

# Ou só para o projeto atual
npx skills add marciocobo/buscar-skills --skill buscar-skills -a claude-code
```

Para outro agente, troque `claude-code` pelo ID dele (`cursor`, `codex`...). Depois, abra uma sessão nova do agente e peça, por exemplo: "tem alguma skill para testes com Playwright?".

Evite manter instalada outra skill que também busque skills: as duas responderiam aos mesmos pedidos, e a outra pode instalar sem perguntar.

### 2. Ativar a proteção (recomendado)

É um hook do Claude Code que impede a instalação de skills sem a sua decisão, mesmo que o modelo não siga as instruções. Ele não vem junto com a skill, então configure uma vez. Baixe o arquivo:

```bash
mkdir -p ~/.claude/hooks
curl -fsSL https://raw.githubusercontent.com/marciocobo/buscar-skills/main/.claude/hooks/guard-skills-install.mjs -o ~/.claude/hooks/guard-skills-install.mjs
```

Depois, junte este trecho ao seu `~/.claude/settings.json`, sem apagar o que já existe nele:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$HOME/.claude/hooks/guard-skills-install.mjs\"",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

### Atualizar ou remover

```bash
npx skills update buscar-skills -g    # sem -g se instalou só em um projeto
npx skills remove buscar-skills -g
```

Para desligar a proteção, apague o trecho dela do `~/.claude/settings.json`.

## O que a skill faz

Você pede em linguagem normal, e o agente segue estes passos:

1. **Confere o que você já tem.** Se uma skill instalada já resolve, ele avisa e para por aí.
2. **Busca** no skills.sh com termos variados, sem enviar nomes de clientes nem dados privados.
3. **Avalia** até três candidatas: auditorias de segurança, arquivos, conteúdo e quem publicou.
4. **Recomenda** uma, mostrando as evidências e o comando exato.
5. **Instala só se você aprovar**, e depois explica como atualizar ou remover.

### Exemplos

| Você pede | O que o agente deve fazer |
| --- | --- |
| "Tem alguma skill para testes com Playwright?" | Busca, avalia e apresenta as opções. Não instala nada, só pergunta. |
| "Instala a melhor skill de React neste projeto" | Avalia, diz qual escolheu e onde vai instalar, e só então instala. |
| "Quero a skill oficial da ferramenta X" | Confere quem publicou cada opção e avisa quando o nome imita o do fornecedor, mas o autor é outro. |
| "Acha uma skill para o relatório da cliente Acme, só preciso uma vez" | Busca por "report generation", sem citar a Acme, e oferece usar a skill uma vez sem instalar. |
| "Instala uma skill boa" | Pergunta para qual tarefa, antes de buscar. |

Uma resposta típica (ilustrativa, com nomes e números fictícios):

```
Recomendo a example-org/agent-skills@react-performance: regras de desempenho
para React, publicadas pelo próprio fornecedor.
120 mil instalações · 8 mil estrelas · aprovada nas auditorias · sem código executável
https://skills.sh/example-org/agent-skills/react-performance

Descartei a example-react.example.com@react-performance: apesar do nome,
é de outro autor, e não tem auditoria.

Quer que eu instale neste projeto?
  npx skills add example-org/agent-skills --skill react-performance -a claude-code
```

### Avaliar uma skill sem o agente

Com este repositório clonado, o script de avaliação também funciona sozinho:

```bash
node buscar-skills/scripts/vet-skill.mjs <fonte> <skill>
```

`<fonte>` é o que vem antes do `@` no resultado do `npx skills find`.

| Resultado | Significado |
| --- | --- |
| `approved` | Nenhum auditor apontou risco, e a skill não traz código. |
| `review` | Um auditor apontou risco, ela traz código ou o repositório está arquivado. Leia antes de decidir. |
| `blocked` | Dois ou mais auditores apontaram risco. Não é recomendada. |
| `no-data` | Não há auditoria disponível. Não conta como aprovada. |

## Saiba mais

- [Documentação completa](buscar-skills/README.md) (em inglês): como a skill avalia, o script de verificação e os limites

## Licença

[MIT](LICENSE), Copyright (c) 2026 Marcio Cobo. Veja também os [avisos de terceiros](buscar-skills/THIRD_PARTY_NOTICES.md).
