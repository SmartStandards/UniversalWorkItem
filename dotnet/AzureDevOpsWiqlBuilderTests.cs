<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <MSBuildAllProjects Condition="'$(MSBuildVersion)' == '' Or '$(MSBuildVersion)' &lt; '16.0'">$(MSBuildAllProjects);$(MSBuildThisFileFullPath)</MSBuildAllProjects>
    <HasSharedItems>true</HasSharedItems>
    <SharedGUID>cf0a161a-99ba-4f01-af5e-16c6fcbc85ae</SharedGUID>
  </PropertyGroup>
  <PropertyGroup Label="Configuration">
    <Import_RootNamespace>Collaboration.WorkTracking</Import_RootNamespace>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsClient.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsCatalog.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsFieldInfo.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsValueMapping.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsWiqlBuilder.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\WorkItemCustomFieldExtensions.cs" />
    <Compile Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsWorkItemRepository.cs" />
  </ItemGroup>
  <ItemGroup>
    <None Include="$(MSBuildThisFileDirectory)Connectors\AzureDevOpsClient.cs.new" />
  </ItemGroup>
</Project>