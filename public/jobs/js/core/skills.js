// The skills Artha Jobs understands: one list used to read résumés and job descriptions the same way.
// Each entry: [label, group, aliases, related]. Plain aliases match whole words in any case; aliases that start with "="
// are case-sensitive (so "Go", "Swift" or "Excel" aren't found inside ordinary sentences); RegExps are used as written.
// `related` skills give partial credit (someone who knows AWS isn't a stranger to GCP).

export const GROUPS = {
  lang: 'Languages', web: 'Web & frontend', back: 'Backend & APIs', mobile: 'Mobile', data: 'Data engineering', db: 'Databases', cloud: 'Cloud', devops: 'DevOps & infra',
  ml: 'Machine learning', genai: 'GenAI & LLMs', bi: 'Analytics & BI', test: 'Testing', sec: 'Security', product: 'Product & business', design: 'Design', hw: 'Hardware & embedded',
  sales: 'Sales & marketing', fin: 'Finance & HR', tool: 'Tools & practices',
};

const inList = (w) => new RegExp(`(?:^|[,/|•·(:;]\\s*|\\band\\s+|\\bor\\s+|\\bin\\s+)${w}(?=\\s*(?:[,/|•·);.]|$|\\band\\b|\\bor\\b|programming|developer|language))`, 'gm');

const S = [
  // languages
  ['Python', 'lang', ['python', 'python3'], ['Java', 'R']],
  ['Java', 'lang', ['java', 'core java', 'java 8', 'java 11', 'java 17', 'j2ee', 'jee'], ['Kotlin', 'Scala', 'C#']],
  ['JavaScript', 'lang', ['javascript', 'java script', 'es6', '=JS'], ['TypeScript']],
  ['TypeScript', 'lang', ['typescript', 'type script'], ['JavaScript']],
  ['C++', 'lang', ['c++', 'cpp', 'c++11', 'c++14', 'c++17'], ['C', 'Rust']],
  ['C#', 'lang', ['c#', 'c sharp', 'csharp'], ['Java', '.NET']],
  ['C', 'lang', [inList('C'), 'c programming', 'embedded c'], ['C++']],
  ['Go', 'lang', ['golang', inList('Go'), 'go lang'], ['Java', 'Rust']],
  ['Rust', 'lang', [inList('Rust'), 'rustlang'], ['C++', 'Go']],
  ['Kotlin', 'lang', ['kotlin'], ['Java', 'Android']],
  ['Swift', 'lang', [inList('Swift'), 'swiftui'], ['iOS']],
  ['Scala', 'lang', ['scala'], ['Java', 'Spark']],
  ['R', 'lang', [inList('R'), 'r programming', 'rstudio', 'r studio', 'tidyverse'], ['Python', 'SAS']],
  ['PHP', 'lang', ['php'], []],
  ['Ruby', 'lang', ['=Ruby', 'ruby on rails', 'rails'], []],
  ['Bash', 'lang', ['bash', 'shell script', 'shell scripting', 'unix shell'], ['Linux', 'Python']],
  ['SQL', 'lang', ['sql', 'pl/sql', 'plsql', 't-sql', 'tsql', 'advanced sql'], ['PostgreSQL', 'MySQL', 'BigQuery']],
  ['MATLAB', 'lang', ['matlab', 'simulink'], ['Python']],
  ['SAS', 'lang', ['=SAS'], ['R']],
  ['VBA', 'lang', ['vba', 'excel macros'], ['Excel']],
  ['Solidity', 'lang', ['solidity', 'smart contracts'], []],

  // web
  ['HTML', 'web', ['html', 'html5'], ['CSS']],
  ['CSS', 'web', ['css', 'css3', 'sass', 'scss', 'tailwind', 'tailwindcss', 'bootstrap'], ['HTML']],
  ['React', 'web', ['react.js', 'reactjs', '=React', 'react js', 'redux'], ['Next.js', 'Vue', 'Angular']],
  ['Next.js', 'web', ['next.js', 'nextjs'], ['React']],
  ['Angular', 'web', ['angular', 'angularjs', 'rxjs'], ['React', 'Vue']],
  ['Vue', 'web', ['vue', 'vue.js', 'vuejs', 'nuxt'], ['React', 'Angular']],
  ['Svelte', 'web', ['svelte', 'sveltekit'], ['React']],
  ['GraphQL', 'web', ['graphql', 'apollo'], ['REST APIs']],
  ['WebSockets', 'web', ['websocket', 'websockets', 'socket.io'], []],

  // backend
  ['Node.js', 'back', ['node.js', 'nodejs', '=Node', 'node js'], ['Express', 'JavaScript']],
  ['Express', 'back', ['express.js', 'expressjs', inList('Express')], ['Node.js']],
  ['NestJS', 'back', ['nestjs', 'nest.js'], ['Node.js']],
  ['Spring Boot', 'back', ['spring boot', 'springboot', 'spring mvc', 'spring framework', 'spring cloud', inList('Spring'), 'hibernate'], ['Java', 'Microservices']],
  ['Django', 'back', ['django', 'drf'], ['Flask', 'FastAPI', 'Python']],
  ['Flask', 'back', ['=Flask'], ['Django', 'FastAPI', 'Python']],
  ['FastAPI', 'back', ['fastapi', 'fast api'], ['Flask', 'Django', 'Python']],
  ['.NET', 'back', ['.net', 'dotnet', 'asp.net', '.net core'], ['C#']],
  ['Laravel', 'back', ['laravel'], ['PHP']],
  ['REST APIs', 'back', ['rest api', 'rest apis', 'restful', 'restful apis', 'restful services', '=REST', 'api development', 'api design', 'rest services'], ['GraphQL', 'gRPC', 'Microservices']],
  ['gRPC', 'back', ['grpc', 'protobuf', 'protocol buffers'], ['REST APIs']],
  ['Microservices', 'back', ['microservice', 'microservices', 'micro services', 'service oriented architecture'], ['REST APIs', 'Kubernetes']],
  ['System Design', 'back', ['system design', 'distributed systems', 'distributed system', 'scalable systems', 'high level design', 'low level design'], ['Microservices']],
  ['Data Structures & Algorithms', 'back', ['data structures', 'data structures and algorithms', 'algorithms', '=DSA'], []],
  ['RabbitMQ', 'back', ['rabbitmq', 'activemq', 'amazon sqs', '=SQS'], ['Kafka']],

  // mobile
  ['Android', 'mobile', ['android', 'jetpack compose', 'android sdk'], ['Kotlin', 'Java', 'Flutter']],
  ['iOS', 'mobile', ['ios', 'xcode', 'uikit', 'objective-c', 'objective c'], ['Swift', 'Flutter']],
  ['Flutter', 'mobile', ['flutter', '=Dart'], ['React Native', 'Android', 'iOS']],
  ['React Native', 'mobile', ['react native', 'react-native'], ['React', 'Flutter']],

  // data engineering
  ['Spark', 'data', ['apache spark', '=Spark', 'pyspark', 'spark sql', 'spark streaming'], ['Hadoop', 'Databricks', 'Flink']],
  ['PySpark', 'data', ['pyspark'], ['Spark', 'Python']],
  ['Hadoop', 'data', ['hadoop', 'hdfs', 'mapreduce', '=YARN', '=Hive', 'apache hive', 'hiveql'], ['Spark']],
  ['Kafka', 'data', ['kafka', 'confluent', 'kafka streams'], ['Kinesis', 'Pub/Sub', 'Flink', 'RabbitMQ']],
  ['Flink', 'data', ['flink'], ['Kafka', 'Spark', 'Beam']],
  ['Beam', 'data', ['apache beam', 'google dataflow', 'cloud dataflow', '=Dataflow'], ['Flink', 'Spark']],
  ['Airflow', 'data', ['airflow', 'cloud composer', '=MWAA'], ['Dagster', 'Prefect', 'Data Pipelines']],
  ['Dagster', 'data', ['dagster'], ['Airflow', 'Prefect']],
  ['Prefect', 'data', ['=Prefect'], ['Airflow', 'Dagster']],
  ['dbt', 'data', ['dbt', 'data build tool'], ['SQL', 'Data Modeling']],
  ['ETL', 'data', ['etl', 'elt', 'etl/elt', 'data ingestion', 'data integration', 'informatica', 'talend', 'ssis'], ['Data Pipelines']],
  ['Data Pipelines', 'data', ['data pipeline', 'data pipelines', 'batch processing', 'stream processing', 'streaming pipelines', 'real-time pipelines'], ['ETL', 'Airflow']],
  ['Data Warehousing', 'data', ['data warehouse', 'data warehousing', 'data warehouses', '=DWH', 'star schema', 'snowflake schema'], ['Data Modeling', 'Snowflake', 'BigQuery', 'Redshift']],
  ['Data Modeling', 'data', ['data model', 'data modeling', 'data modelling', 'data models', 'dimensional modeling', 'dimensional modelling', 'schema design'], ['Data Warehousing', 'dbt']],
  ['Data Lake', 'data', ['data lake', 'data lakes', 'lakehouse', 'delta lake', 'iceberg', 'apache iceberg', 'apache hudi', '=Hudi'], ['Databricks', 'Data Warehousing']],
  ['Databricks', 'data', ['databricks', 'unity catalog'], ['Spark', 'Snowflake']],
  ['Data Quality', 'data', ['data quality', 'great expectations', 'data validation', 'data observability', 'data governance'], []],
  ['CDC', 'data', ['change data capture', '=CDC', 'debezium'], ['Kafka']],

  // databases
  ['PostgreSQL', 'db', ['postgresql', 'postgres', 'psql'], ['MySQL', 'SQL']],
  ['MySQL', 'db', ['mysql', 'mariadb'], ['PostgreSQL', 'SQL']],
  ['SQL Server', 'db', ['sql server', 'mssql', 'ms sql'], ['PostgreSQL', 'SQL']],
  ['Oracle Database', 'db', ['oracle database', 'oracle db', '=Oracle'], ['PostgreSQL', 'SQL']],
  ['MongoDB', 'db', ['mongodb', 'mongo', 'mongo db'], ['NoSQL', 'DynamoDB']],
  ['Redis', 'db', ['redis', 'memcached'], ['NoSQL']],
  ['Cassandra', 'db', ['cassandra', 'scylladb'], ['DynamoDB', 'NoSQL']],
  ['DynamoDB', 'db', ['dynamodb', 'dynamo db'], ['MongoDB', 'NoSQL', 'AWS']],
  ['Elasticsearch', 'db', ['elasticsearch', 'elastic search', 'opensearch', 'elk', 'kibana', 'logstash'], []],
  ['NoSQL', 'db', ['nosql', 'no-sql', 'non-relational'], ['MongoDB', 'Cassandra', 'DynamoDB']],
  ['Snowflake', 'db', ['=Snowflake', 'snowpark', 'snowpipe'], ['BigQuery', 'Redshift', 'Databricks']],
  ['BigQuery', 'db', ['bigquery', 'big query'], ['Snowflake', 'Redshift', 'GCP']],
  ['Redshift', 'db', ['redshift'], ['BigQuery', 'Snowflake', 'AWS']],
  ['Neo4j', 'db', ['neo4j', 'graph database', 'graph databases', 'cypher'], ['Knowledge Graphs']],

  // cloud
  ['AWS', 'cloud', ['aws', 'amazon web services', '=EC2', '=S3', 'aws lambda', 'aws glue', '=EMR', 'cloudwatch', 'cloudformation', 'amazon s3', 'athena', 'step functions', '=ECS', '=EKS', 'kinesis'], ['GCP', 'Azure']],
  ['GCP', 'cloud', ['gcp', 'google cloud', 'google cloud platform', 'cloud run', 'cloud functions', 'dataproc', '=GKE'], ['AWS', 'Azure']],
  ['Azure', 'cloud', ['azure', 'microsoft azure', 'azure data factory', '=ADF', 'azure devops', 'azure synapse', 'synapse', 'azure functions', '=AKS'], ['AWS', 'GCP']],
  ['Kinesis', 'cloud', ['kinesis'], ['Kafka', 'AWS']],
  ['Pub/Sub', 'cloud', ['pub/sub', 'pubsub', 'google pub/sub'], ['Kafka', 'GCP']],
  ['Serverless', 'cloud', ['serverless', 'aws lambda', 'cloud functions'], ['AWS']],

  // devops
  ['Docker', 'devops', ['docker', 'dockerized', 'containerization', 'containerisation', 'containers', 'docker compose'], ['Kubernetes']],
  ['Kubernetes', 'devops', ['kubernetes', 'k8s', '=Helm', 'k3s', 'openshift', '=GKE', '=EKS', '=AKS'], ['Docker']],
  ['Terraform', 'devops', ['terraform', 'infrastructure as code', '=IaC', 'pulumi', 'cloudformation'], ['Ansible', 'AWS']],
  ['Ansible', 'devops', ['ansible', 'puppet', '=Chef'], ['Terraform']],
  ['CI/CD', 'devops', ['ci/cd', 'ci cd', 'cicd', 'continuous integration', 'continuous delivery', 'continuous deployment', 'jenkins', 'github actions', 'gitlab ci', 'circleci', 'argocd', 'argo cd', 'bamboo', 'teamcity'], ['Git', 'Docker']],
  ['Linux', 'devops', ['linux', 'unix', 'ubuntu', 'rhel', 'centos'], ['Bash']],
  ['Monitoring', 'devops', ['prometheus', 'grafana', 'datadog', 'new relic', 'splunk', 'observability', 'opentelemetry', 'pagerduty'], ['SRE']],
  ['SRE', 'devops', ['site reliability', '=SRE', 'incident management', 'on-call'], ['Monitoring']],
  ['Networking', 'devops', ['tcp/ip', 'computer networks', 'load balancing', 'nginx', 'dns', 'networking protocols'], ['Linux']],

  // machine learning
  ['Machine Learning', 'ml', ['machine learning', '=ML', 'ml models', 'predictive modeling', 'predictive modelling', 'supervised learning', 'statistical modeling', 'statistical modelling'], ['Deep Learning', 'Data Science', 'Scikit-learn']],
  ['Deep Learning', 'ml', ['deep learning', 'neural network', 'neural networks', 'cnn', 'rnn', 'lstm'], ['PyTorch', 'TensorFlow', 'Machine Learning']],
  ['Data Science', 'ml', ['data science', 'data scientist'], ['Machine Learning', 'Statistics']],
  ['PyTorch', 'ml', ['pytorch', 'torch'], ['TensorFlow', 'Deep Learning']],
  ['TensorFlow', 'ml', ['tensorflow', 'keras', 'tf2'], ['PyTorch', 'Deep Learning']],
  ['Scikit-learn', 'ml', ['scikit-learn', 'scikit learn', 'sklearn', 'xgboost', 'lightgbm', 'catboost', 'random forest', 'gradient boosting'], ['Machine Learning']],
  ['Pandas & NumPy', 'ml', ['pandas', 'numpy', 'scipy', 'polars'], ['Python']],
  ['NLP', 'ml', ['nlp', 'natural language processing', 'spacy', 'nltk', 'text classification', 'sentiment analysis', 'named entity recognition'], ['LLMs', 'Hugging Face']],
  ['Computer Vision', 'ml', ['computer vision', 'opencv', 'object detection', 'image segmentation', 'yolo', 'image classification', '=OCR'], ['Deep Learning']],
  ['Hugging Face', 'ml', ['hugging face', 'huggingface', 'transformers library', '=Transformers', 'transformer models'], ['LLMs', 'NLP', 'PyTorch']],
  ['MLOps', 'ml', ['mlops', 'ml ops', 'mlflow', 'kubeflow', 'sagemaker', 'vertex ai', 'azure ml', 'azure machine learning', 'model deployment', 'model monitoring', 'model serving', 'weights and biases', 'feature store', 'llmops'], ['CI/CD', 'Machine Learning']],
  ['Recommendation Systems', 'ml', ['recommendation system', 'recommendation systems', 'recommender', 'recommender systems', 'ranking models', 'personalization'], ['Machine Learning']],
  ['Time Series', 'ml', ['time series', 'time-series', 'forecasting', 'arima', 'prophet'], ['Statistics', 'Machine Learning']],
  ['Reinforcement Learning', 'ml', ['reinforcement learning', 'rlhf', '=DPO', '=RL'], ['Deep Learning']],
  ['Statistics', 'ml', ['statistics', 'statistical analysis', 'hypothesis testing', 'regression analysis', 'probability', 'bayesian', 'causal inference'], ['A/B Testing']],
  ['Feature Engineering', 'ml', ['feature engineering', 'feature selection'], ['Machine Learning']],
  ['Explainable AI', 'ml', ['shap', 'explainability', 'explainable ai', '=XAI', '=LIME', 'interpretability'], ['Machine Learning']],

  // genai
  ['LLMs', 'genai', ['llm', 'llms', 'large language model', 'large language models', '=GPT', 'gpt-4', 'gpt-4o', 'openai', 'gemini', 'claude', 'llama', 'mistral', 'foundation models'], ['Generative AI', 'NLP', 'Hugging Face']],
  ['Generative AI', 'genai', ['generative ai', 'genai', 'gen ai', 'gen-ai', 'diffusion models', 'stable diffusion'], ['LLMs']],
  ['RAG', 'genai', ['=RAG', 'retrieval augmented generation', 'retrieval-augmented generation', 'graphrag', 'hybrid retrieval', 'semantic search'], ['Vector Databases', 'LLMs']],
  ['LangChain', 'genai', ['langchain', 'lang chain'], ['LangGraph', 'LlamaIndex', 'LLMs']],
  ['LangGraph', 'genai', ['langgraph'], ['LangChain', 'AI Agents']],
  ['LlamaIndex', 'genai', ['llamaindex', 'llama index'], ['LangChain', 'RAG']],
  ['AI Agents', 'genai', ['ai agent', 'ai agents', 'agentic', 'agentic ai', 'multi-agent', 'multi agent', 'autogen', 'crewai', 'llm agents', 'mcp', 'model context protocol', 'tool calling', 'function calling'], ['LangGraph', 'LLMs']],
  ['Prompt Engineering', 'genai', ['prompt engineering', 'prompt design', 'prompting', 'prompt tuning'], ['LLMs']],
  ['Vector Databases', 'genai', ['vector database', 'vector databases', 'vector db', 'vector store', 'faiss', 'pinecone', 'weaviate', 'chroma', 'chromadb', 'qdrant', 'milvus', 'pgvector', 'embeddings'], ['RAG']],
  ['LLM Fine-tuning', 'genai', ['fine-tuning', 'fine tuning', 'finetuning', 'fine-tuned', 'fine-tune', 'lora', 'qlora', 'peft', 'deepspeed', '=SFT'], ['LLMs', 'PyTorch', 'Hugging Face']],
  ['LLM Evaluation', 'genai', ['ragas', 'llm evaluation', 'golden set', 'golden sets', 'golden-set', 'model evaluation', 'langsmith', 'deepeval', 'hallucination'], ['LLMs']],
  ['LLM Serving', 'genai', ['vllm', 'tensorrt', 'triton', 'llm serving', 'llm inference', 'model inference', 'onnx', 'quantization', 'text generation inference'], ['LLMs', 'MLOps']],
  ['Knowledge Graphs', 'genai', ['knowledge graph', 'knowledge graphs', 'ontology'], ['Neo4j']],

  // analytics
  ['Data Analysis', 'bi', ['data analysis', 'data analytics', 'data analyst', 'analytical skills', 'exploratory data analysis', '=EDA', 'data insights', 'ad hoc analysis', 'ad-hoc analysis'], ['SQL', 'Excel']],
  ['Power BI', 'bi', ['power bi', 'powerbi', '=DAX', 'power query'], ['Tableau', 'Looker', 'Dashboards']],
  ['Tableau', 'bi', ['tableau'], ['Power BI', 'Looker', 'Dashboards']],
  ['Looker', 'bi', ['=Looker', 'lookml', 'looker studio', 'data studio'], ['Tableau', 'Power BI', 'Dashboards']],
  ['Dashboards', 'bi', ['dashboard', 'dashboards', 'dashboarding', 'data visualization', 'data visualisation', 'metabase', 'superset', 'qlik', 'qlikview', 'qliksense', 'matplotlib', 'seaborn', 'plotly', 'streamlit'], ['Power BI', 'Tableau', 'Looker']],
  ['Excel', 'bi', ['=Excel', 'ms excel', 'microsoft excel', 'advanced excel', 'google sheets', 'pivot table', 'pivot tables', 'vlookup', 'xlookup'], ['Data Analysis']],
  ['A/B Testing', 'bi', ['a/b test', 'a/b testing', 'a/b tests', 'ab testing', 'experimentation', 'split testing'], ['Statistics']],
  ['KPIs & Metrics', 'bi', ['kpi', 'kpis', 'metric definition', 'business metrics', 'product metrics', 'okr', 'okrs'], ['Data Analysis']],
  ['Google Analytics', 'bi', ['google analytics', '=GA4', 'mixpanel', 'amplitude', 'clevertap', 'segment.io'], ['Data Analysis']],

  // testing
  ['Selenium', 'test', ['selenium', 'webdriver'], ['Playwright', 'Cypress', 'Test Automation']],
  ['Playwright', 'test', ['playwright', 'puppeteer'], ['Selenium', 'Cypress']],
  ['Cypress', 'test', ['cypress'], ['Selenium', 'Playwright']],
  ['Test Automation', 'test', ['test automation', 'automation testing', 'automated testing', 'automated tests', 'testng', 'appium', 'robot framework', 'cucumber', '=REST Assured', '=Rest Assured', '=RestAssured', 'karate'], ['Selenium', 'Unit Testing']],
  ['Manual Testing', 'test', ['manual testing', 'test cases', 'functional testing', 'regression testing', 'smoke testing', '=UAT', 'user acceptance testing', 'test plans'], ['Test Automation']],
  ['Unit Testing', 'test', ['unit testing', 'unit tests', 'unit test', 'junit', 'pytest', 'jest', 'mockito', '=TDD', 'test driven development', 'test-driven development'], ['Test Automation']],
  ['Performance Testing', 'test', ['performance testing', 'load testing', 'jmeter', 'k6', 'gatling', 'locust'], []],
  ['API Testing', 'test', ['api testing', 'postman', 'swagger', 'soapui'], ['REST APIs']],

  // security
  ['Cybersecurity', 'sec', ['cybersecurity', 'cyber security', 'information security', 'infosec', 'siem', '=SOC', 'threat detection', 'vulnerability assessment', 'incident response'], []],
  ['Penetration Testing', 'sec', ['penetration testing', 'pentest', 'vapt', 'ethical hacking', 'burp suite', 'owasp', 'kali linux'], ['Cybersecurity']],
  ['Cloud Security', 'sec', ['cloud security', '=IAM', 'identity and access management', 'zero trust'], ['Cybersecurity']],
  ['OAuth & SSO', 'sec', ['oauth', 'oauth2', 'oidc', 'saml', '=SSO', '=JWT', 'keycloak', 'okta'], []],

  // product & business
  ['Product Management', 'product', ['product management', 'product manager', 'product owner', 'product roadmap', 'product strategy', 'product discovery', 'user stories', '=PRD', '=PRDs', 'backlog'], ['Agile', 'Stakeholder Management']],
  ['Project Management', 'product', ['project management', 'program management', '=PMP', 'project manager', 'project planning', 'prince2'], ['Agile', 'Stakeholder Management']],
  ['Business Analysis', 'product', ['business analysis', 'business analyst', 'requirements gathering', 'requirement gathering', 'requirement analysis', '=BRD', '=FRD', 'gap analysis', 'process mapping'], ['Stakeholder Management']],
  ['Stakeholder Management', 'product', ['stakeholder management', 'stakeholder communication', 'client management', 'cross-functional', 'cross functional', 'client facing', 'client-facing'], []],
  ['Agile', 'product', ['agile', 'scrum', 'kanban', 'jira', 'sprint planning', 'safe agile', 'confluence'], []],
  ['Salesforce', 'product', ['salesforce', 'apex', 'visualforce', '=SFDC'], ['CRM']],
  ['SAP', 'product', ['=SAP', 'sap abap', 'sap fico', 'sap mm', 's/4hana', 'sap hana'], ['ERP']],
  ['ERP', 'product', ['=ERP', 'oracle erp', 'netsuite', 'microsoft dynamics', 'odoo'], []],
  ['ServiceNow', 'product', ['servicenow', 'service now', 'itsm', '=ITIL'], []],
  ['RPA', 'product', ['=RPA', 'uipath', 'automation anywhere', 'blue prism', 'power automate'], []],

  // design
  ['Figma', 'design', ['figma', 'adobe xd', '=Sketch', 'invision'], ['UI Design', 'UX Design']],
  ['UI Design', 'design', ['ui design', 'ui/ux', 'user interface', 'visual design', 'design systems', 'design system'], ['Figma', 'UX Design']],
  ['UX Design', 'design', ['ux design', 'user experience', 'ux research', 'user research', 'wireframes', 'wireframing', 'prototyping', 'usability testing'], ['UI Design', 'Figma']],
  ['Graphic Design', 'design', ['graphic design', 'photoshop', 'illustrator', 'indesign', 'canva', 'coreldraw'], ['UI Design']],
  ['Video Editing', 'design', ['video editing', 'premiere pro', 'after effects', 'final cut', 'davinci resolve', 'motion graphics'], []],

  // hardware
  ['Embedded Systems', 'hw', ['embedded systems', 'embedded system', 'embedded software', 'firmware', 'microcontroller', 'microcontrollers', 'rtos', 'arduino', 'stm32', 'raspberry pi', 'esp32'], ['C', 'C++']],
  ['VLSI', 'hw', ['vlsi', 'verilog', 'systemverilog', 'vhdl', '=RTL', 'fpga', 'cadence', 'synopsys', '=UVM'], []],
  ['PCB Design', 'hw', ['pcb design', 'altium', 'kicad', 'circuit design', 'schematic design'], ['Embedded Systems']],
  ['PLC & SCADA', 'hw', ['=PLC', 'scada', 'industrial automation', '=HMI'], []],
  ['Power Systems', 'hw', ['power systems', 'power electronics', 'electrical design', 'switchgear', 'autocad electrical', 'etap'], ['MATLAB']],
  ['CAD', 'hw', ['autocad', 'solidworks', 'catia', 'creo', 'ansys', 'revit', 'cad/cam'], []],
  ['IoT', 'hw', ['iot', 'internet of things', 'mqtt'], ['Embedded Systems']],
  ['Robotics', 'hw', ['robotics', '=ROS', '=ROS2'], ['Embedded Systems']],

  // sales & marketing
  ['Digital Marketing', 'sales', ['digital marketing', 'performance marketing', 'google ads', 'meta ads', 'facebook ads', '=PPC', 'paid media', 'paid campaigns'], ['SEO', 'Google Analytics']],
  ['SEO', 'sales', ['=SEO', 'search engine optimization', 'search engine optimisation', 'semrush', 'ahrefs', '=SEM', 'keyword research'], ['Content Writing', 'Digital Marketing']],
  ['Content Writing', 'sales', ['content writing', 'copywriting', 'content strategy', 'content creation', 'blog writing', 'technical writing'], ['SEO']],
  ['Social Media', 'sales', ['social media marketing', 'social media management', 'instagram marketing', 'community management', 'influencer marketing'], ['Digital Marketing']],
  ['Email Marketing', 'sales', ['email marketing', 'mailchimp', 'marketing automation', 'hubspot', 'klaviyo'], ['Digital Marketing', 'CRM']],
  ['CRM', 'sales', ['=CRM', 'zoho crm', 'customer relationship management', 'leadsquared', 'freshsales'], ['Salesforce']],
  ['Sales', 'sales', ['b2b sales', 'inside sales', 'field sales', 'enterprise sales', 'saas sales', 'sales targets', 'cold calling', 'lead generation', 'business development', 'account management', 'key account'], ['CRM']],
  ['Customer Support', 'sales', ['customer support', 'customer service', 'customer success', 'zendesk', 'freshdesk', 'technical support', 'voice process', 'non-voice process'], ['CRM']],

  // finance & HR
  ['Accounting', 'fin', ['accounting', 'bookkeeping', 'tally', 'tally erp', 'tally prime', 'quickbooks', 'accounts payable', 'accounts receivable', 'bank reconciliation', 'general ledger', 'zoho books'], ['Taxation']],
  ['Taxation', 'fin', ['=GST', 'gst returns', '=TDS', 'income tax', 'taxation', 'direct tax', 'indirect tax'], ['Accounting']],
  ['Financial Analysis', 'fin', ['financial analysis', 'financial modeling', 'financial modelling', 'valuation', 'fp&a', 'variance analysis', 'budgeting', 'equity research', 'investment analysis'], ['Excel', 'Accounting']],
  ['Audit', 'fin', ['auditing', 'internal audit', 'statutory audit', 'audit planning', 'sox compliance', 'ind as', '=IFRS'], ['Accounting']],
  ['Risk & Compliance', 'fin', ['risk management', 'risk analysis', 'credit risk', 'fraud detection', 'aml', '=KYC', 'regulatory compliance', 'risk scoring'], []],
  ['Recruitment', 'fin', ['recruitment', 'talent acquisition', 'end to end recruitment', 'sourcing candidates', 'boolean search', 'it recruitment', 'naukri', 'headhunting'], ['HR Operations']],
  ['HR Operations', 'fin', ['hr operations', 'employee engagement', 'payroll', 'onboarding', 'hris', 'hrms', 'darwinbox', 'keka', 'workday', 'employee relations'], ['Recruitment']],

  // tools & practices
  ['Git', 'tool', ['git', 'github', 'gitlab', 'bitbucket', 'version control'], []],
  ['Code Review', 'tool', ['code review', 'code reviews', 'clean code', 'design patterns', 'solid principles', '=OOP', '=OOPS', 'object oriented programming', 'object-oriented'], []],
  ['Leadership', 'tool', ['mentoring', 'mentored', 'team lead', 'led a team', 'people management', 'leading a team', 'team management', 'technical leadership'], []],
  ['Blockchain', 'tool', ['blockchain', 'web3', 'ethereum', 'defi', 'hyperledger'], ['Solidity']],
  ['Crypto Trading', 'tool', ['algorithmic trading', 'quantitative trading', 'quant research', 'market making', 'backtesting'], ['Python', 'Statistics']],
];

export const SKILLS = S.map(([label, group, aliases, related]) => ({ label, group, aliases, related }));
const BY_LABEL = new Map(SKILLS.map((s) => [s.label, s]));
export const skillInfo = (label) => BY_LABEL.get(label) || null;
export const relatedSkills = (label) => (BY_LABEL.get(label) || { related: [] }).related;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s\\-/]+');
const EDGE_L = '(?<![A-Za-z0-9+#@])';
const EDGE_R = '(?![A-Za-z0-9+#])';

// Two big alternations (any case / exact case) plus the hand-written patterns, built once.
let compiled = null;
function compile() {
  if (compiled) return compiled;
  const any = new Map();
  const exact = new Map();
  const patterns = [];
  const add = (map, k, label) => { if (!map.has(k)) map.set(k, []); if (!map.get(k).includes(label)) map.get(k).push(label); };
  for (const s of SKILLS) {
    for (const a of s.aliases) {
      if (a instanceof RegExp) patterns.push({ re: a, label: s.label });
      else if (a[0] === '=') add(exact, a.slice(1), s.label);
      else add(any, a, s.label);
    }
  }
  const alt = (map) => [...map.keys()].sort((a, b) => b.length - a.length).map(esc).join('|');
  const keyOf = (t) => t.toLowerCase().replace(/[\s\-/]+/g, ' ');
  const anyByKey = new Map();
  for (const [k, labels] of any) anyByKey.set(keyOf(k), labels);
  // A trailing ".js"-style dot is part of the alias; a sentence's full stop is not.
  compiled = {
    any: new RegExp(`${EDGE_L}(?:${alt(any)})${EDGE_R}`, 'gi'), anyByKey, keyOf,
    exact: new RegExp(`${EDGE_L}(?:${alt(exact)})${EDGE_R}`, 'g'), exactMap: exact, patterns,
  };
  return compiled;
}

/** Skills found in a text → Map(label → { count, at: [offsets], as: Set(of the wording used) }). */
export function findSkills(text) {
  const t = String(text || '');
  const out = new Map();
  if (!t) return out;
  const c = compile();
  const hit = (label, at, as) => {
    let e = out.get(label);
    if (!e) { e = { count: 0, at: [], as: new Set() }; out.set(label, e); }
    if (e.at.includes(at)) return;
    e.count += 1;
    if (e.at.length < 40) e.at.push(at);
    e.as.add(as);
  };
  for (const m of t.matchAll(c.any)) for (const l of c.anyByKey.get(c.keyOf(m[0])) || []) hit(l, m.index, m[0]);
  for (const m of t.matchAll(c.exact)) {
    const key = m[0].replace(/\s+/g, ' ');
    for (const l of c.exactMap.get(key) || c.exactMap.get(m[0]) || []) hit(l, m.index, m[0]);
  }
  for (const p of c.patterns) { p.re.lastIndex = 0; for (const m of t.matchAll(p.re)) hit(p.label, m.index, p.label); }
  // "JavaScript" isn't Java, "React Native" isn't only React, "power BI" isn't "BI": longest match already wins above.
  return out;
}

export const skillLabels = (text) => [...findSkills(text).keys()];

/** The list's own spelling for something typed by hand ("k8s" → "Kubernetes"); the text itself when it isn't in the list. */
export function canonicalSkill(typed) {
  const t = String(typed || '').trim();
  if (!t) return '';
  if (BY_LABEL.has(t)) return t;
  const low = t.toLowerCase();
  const same = SKILLS.find((s) => s.label.toLowerCase() === low || s.aliases.some((a) => typeof a === 'string' && a.replace(/^=/, '').toLowerCase() === low));
  return same ? same.label : t.slice(0, 40);
}

/** How well a set of known skills covers one wanted skill: 1 known, 0.5 closely related, 0 missing. */
export function coverage(wanted, known) {
  if (known.has(wanted)) return 1;
  const info = BY_LABEL.get(wanted);
  if (info && info.related.some((r) => known.has(r))) return 0.5;
  return 0;
}
